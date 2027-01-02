// Voice dictation for the Chief / Workplace chat: validates audio, limits requests per workspace and sets the reply language.
import { transcribeWithAudioModels, aiCtx } from './llm.js';

export const MAX_VOICE_SECONDS = 60;
export const MAX_VOICE_BYTES = 44 + 16000 * 2 * 61;
export const MAX_VOICE_BODY = 3 * 1024 * 1024;

const NAMES = {
  english: 'en', telugu: 'te', hindi: 'hi', tamil: 'ta', kannada: 'kn', malayalam: 'ml', bengali: 'bn',
  marathi: 'mr', gujarati: 'gu', punjabi: 'pa', urdu: 'ur', odia: 'or', arabic: 'ar', spanish: 'es',
  french: 'fr', german: 'de', japanese: 'ja', korean: 'ko', chinese: 'zh', portuguese: 'pt', russian: 'ru',
  italian: 'it', indonesian: 'id', turkish: 'tr', vietnamese: 'vi', thai: 'th',
};

export function normalizeLanguage(v) {
  let s = String(v || '').trim().toLowerCase().replace(/_/g, '-');
  if (NAMES[s]) return NAMES[s];
  if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/.test(s)) return '';
  try { s = Intl.getCanonicalLocales(s)[0].split('-')[0]; } catch { return ''; }
  return s === 'und' ? '' : s;
}

export function languageName(code) {
  const c = normalizeLanguage(code);
  if (!c) return '';
  try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(c) || c; } catch { return c; }
}

export function parseTranscript(raw) {
  const s = String(raw || '').trim();
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  let d;
  try { d = JSON.parse(a >= 0 && b > a ? s.slice(a, b + 1) : ''); } catch { throw new Error('Invalid transcription'); }
  if (!d || typeof d.text !== 'string') throw new Error('Invalid transcription');
  const text = d.text.trim().slice(0, 12000);
  if (!text) return { text: '', language: 'und' };
  const language = normalizeLanguage(d.language);
  if (!language) throw new Error('Invalid transcription language');
  return { text, language };
}

export function voiceLanguageRule(code) {
  const c = normalizeLanguage(code);
  if (!c) return '';
  const name = languageName(c);
  return '\n- Reply language: the user dictated this message in ' + name + ' (' + c + '). Write your reply and any follow-up questions in ' + name
    + ', using its normal writing system. If the user mixed English with that language, match that natural mix. '
    + 'If the user edited the dictated text into a different language, reply in the language of the edited text. '
    + 'If the user explicitly asks for another language, follow that request. Preserve product names, links and required action markers unchanged.\n';
}

export function decodeVoice(b, fail) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) fail(400, 'bad_audio', 'Send a voice recording.');
  if (b.format !== 'wav') fail(400, 'bad_type', 'Unsupported audio format.');
  const data = b.audio;
  if (typeof data !== 'string' || !data.length) fail(400, 'empty', 'The recording is empty.');
  if (data.length > Math.ceil(MAX_VOICE_BYTES / 3) * 4) fail(413, 'too_large', 'The recording is too large. Record up to 60 seconds.');
  if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) fail(400, 'bad_audio', 'The recording could not be read.');
  const buf = Buffer.from(data, 'base64');
  if (buf.length > MAX_VOICE_BYTES) fail(413, 'too_large', 'The recording is too large. Record up to 60 seconds.');
  const bad = () => fail(400, 'bad_audio', 'The recording could not be read.');
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') bad();
  if (buf.readUInt32LE(4) + 8 !== buf.length) bad();
  let fmt = false, audio = null;
  for (let p = 12; p + 8 <= buf.length;) {
    const id = buf.toString('ascii', p, p + 4), n = buf.readUInt32LE(p + 4), start = p + 8;
    if (start + n > buf.length) bad();
    if (id === 'fmt ') {
      if (fmt || n < 16) bad();
      fmt = true;
      if (buf.readUInt16LE(start) !== 1 || buf.readUInt16LE(start + 2) !== 1 || buf.readUInt32LE(start + 4) !== 16000
        || buf.readUInt32LE(start + 8) !== 32000 || buf.readUInt16LE(start + 12) !== 2 || buf.readUInt16LE(start + 14) !== 16) {
        fail(400, 'bad_type', 'Unsupported audio format.');
      }
    } else if (id === 'data') {
      if (audio) bad();
      audio = buf.subarray(start, start + n);
    }
    p = start + n + (n % 2);
  }
  if (!fmt || !audio || audio.length < 3200 || audio.length % 2) bad();
  const seconds = audio.length / 32000;
  if (seconds > 60.5) fail(413, 'too_long', 'Record up to 60 seconds at a time.');
  let peak = 0;
  for (let i = 0; i < audio.length; i += 2) { const v = Math.abs(audio.readInt16LE(i)); if (v > peak) peak = v; }
  return { data, seconds, silent: peak < 8 };
}

// Per signed-in workspace. One process serves the app on EC2; a restart clears these short-lived counters.
export function createVoiceHandler({ transcribe = transcribeWithAudioModels, now = Date.now } = {}) {
  const hits = new Map(), active = new Set();
  return async function handleVoice({ st, who, json, body, HttpError }) {
    const fail = (status, code, message) => { throw new HttpError(status, code, message); };
    if (!who?.email) fail(401, 'signed_out', 'Sign in first.');
    const owner = who.email;
    if (typeof body === 'string' && Buffer.byteLength(body) > MAX_VOICE_BODY) fail(413, 'too_large', 'The recording is too large. Record up to 60 seconds.');
    const t = now();
    for (const [k, list] of hits) if (!list.some((x) => t - x < 3600000)) hits.delete(k);
    const list = (hits.get(owner) || []).filter((x) => t - x < 3600000);
    if (active.has(owner)) fail(429, 'voice_busy', 'A recording is already being transcribed. Please wait.');
    if (list.filter((x) => t - x < 60000).length >= 10 || list.length >= 100) fail(429, 'rate_limited', 'Too many voice recordings. Wait a moment and try again.');
    list.push(t); hits.set(owner, list);
    const b = json();
    const audio = decodeVoice(b, fail);
    // Optional context is checked against the signed-in workspace; the request can never choose another workspace.
    if (b.agent_id != null) {
      let data = null;
      try { data = JSON.parse((await st.get('as_data:' + owner))?.v || 'null'); } catch { /* treated as missing */ }
      if (!((data && data.agents) || []).some((a) => a && a.id === Number(b.agent_id))) fail(404, 'no_agent', 'That agent isn’t in your workspace.');
    }
    if (aiCtx()?.email && aiCtx().email !== owner) fail(403, 'forbidden', 'This recording does not belong to your workspace.');
    if (audio.silent) return { text: '', language: 'und', language_name: '', model: null, seconds: audio.seconds };
    if (active.has(owner)) fail(429, 'voice_busy', 'A recording is already being transcribed. Please wait.');
    active.add(owner);
    try {
      const out = await transcribe({ audio: audio.data, seconds: audio.seconds }, parseTranscript);
      return { text: out.text, language: out.language, language_name: languageName(out.language), model: out.model, seconds: Math.round(audio.seconds * 10) / 10 };
    } catch (e) {
      if (e instanceof HttpError) throw e;
      if (e.code === 'credits_exhausted') fail(402, 'credits_exhausted', e.message);
      if (e.code === 'client_limit' || e.code === 'platform_cap') fail(429, e.code, e.message);
      if (e.status === 402) fail(402, 'spend_cap', aiCtx()?.byok ? 'Your AI provider refused the request.' : 'AI spending limit reached.');
      if (e.code === 'no_key') fail(503, 'no_key', e.message);
      if (e.code === 'ai_timeout') fail(504, 'ai_timeout', e.message);
      fail(502, 'transcription_failed', 'Could not transcribe the recording. Please try again or type your message.');
    } finally { active.delete(owner); }
  };
}
export const handleVoice = createVoiceHandler();

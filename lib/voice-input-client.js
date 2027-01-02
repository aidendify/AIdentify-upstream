// Browser-side voice dictation for the Chief / Workplace chat (index.html, /voice-input.js).
(function () {
  'use strict';
  const MAX = 60;
  let h = null, session = null, draft = null, message = '', retry = null, watch = null;
  const settingKey = () => 'aidentify_voice_autosend:' + (h ? h.user() : '');
  function autoSend() { try { return localStorage.getItem(settingKey()) === '1'; } catch { return false; } }

  function styles() {
    if (document.getElementById('wp-voice-style')) return;
    const s = document.createElement('style');
    s.id = 'wp-voice-style';
    s.textContent = '#wpMic{touch-action:manipulation}#wpMic[data-voice=recording]{background:#d13438;border-color:#d13438;color:#fff;box-shadow:0 0 0 4px rgba(209,52,56,.18)}'
      + '#wpMic:disabled{opacity:.55}#wpVoiceBar{margin:6px clamp(12px,3vw,32px) 0;display:flex;align-items:center;justify-content:space-between;gap:6px 12px;flex-wrap:wrap;font-size:12px;line-height:1.4;color:var(--ink)}'
      + '#wpVoiceBar .wpv-status{flex:1 1 150px;min-width:0;overflow-wrap:anywhere}#wpVoiceBar button{font:inherit;border:1px solid var(--bd);background:var(--bg);color:var(--ink);border-radius:8px;padding:5px 10px;cursor:pointer}'
      + '#wpVoiceBar label{display:inline-flex;align-items:center;gap:5px;margin-left:auto;cursor:pointer;color:var(--mute2,var(--ink))}#wpVoiceBar input{margin:0}'
      + 'body.bot-mini #wpVoiceBar{margin:6px 10px 0}@media(max-width:900px){#wpMic{width:42px;height:42px}body.wp-full #wpVoiceBar{margin-bottom:8px}#wpVoiceBar label{min-height:30px}}';
    document.head.appendChild(s);
  }
  const clock = (n) => '0:' + String(Math.min(MAX, Math.floor(n))).padStart(2, '0');

  function paint() {
    if (!h) return;
    const form = document.getElementById('wpForm'), btn = document.getElementById('wpMic');
    if (!form || !btn) return;
    styles();
    let bar = document.getElementById('wpVoiceBar');
    if (!bar) {
      bar = document.createElement('div'); bar.id = 'wpVoiceBar';
      const status = document.createElement('span'); status.className = 'wpv-status'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
      const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = 'Cancel'; cancel.dataset.wpv = 'cancel';
      cancel.onclick = () => { cancelSession(); message = ''; retry = null; paint(); };
      const again = document.createElement('button'); again.type = 'button'; again.textContent = 'Retry transcription'; again.dataset.wpv = 'retry';
      again.onclick = () => { if (!retry || session) return; const r = retry; retry = null; if (r.key !== h.key()) { paint(); return; } const s = newSession(); s.phase = 'processing'; upload(s, r.audio); };
      const label = document.createElement('label');
      const check = document.createElement('input'); check.type = 'checkbox'; check.id = 'wpVoiceAuto';
      check.onchange = () => { try { localStorage.setItem(settingKey(), check.checked ? '1' : '0'); } catch { /* storage may be unavailable */ } localAuto = check.checked; localAutoKey = settingKey(); };
      label.append(check, document.createTextNode('Auto-send voice messages'));
      bar.append(status, cancel, again, label);
      form.insertAdjacentElement('afterend', bar);
    }
    let text = message;
    if (session) {
      if (session.phase === 'starting') text = 'Waiting for microphone permission…';
      else if (session.phase === 'recording') text = 'Recording ' + clock((Date.now() - session.started) / 1000) + ' / 1:00. Tap the microphone to stop.';
      else text = 'Transcribing…';
    }
    const status = bar.querySelector('.wpv-status');
    // Don't reannounce every timer tick to screen readers more than needed.
    if (status.textContent !== text) status.textContent = text;
    bar.querySelector('[data-wpv=cancel]').hidden = !session && !retry;
    bar.querySelector('[data-wpv=retry]').hidden = !retry || !!session;
    bar.querySelector('#wpVoiceAuto').checked = isAuto();
    bar.querySelector('label').hidden = !!session;
    const recording = session && session.phase === 'recording';
    btn.dataset.voice = session ? session.phase : 'idle';
    btn.setAttribute('aria-pressed', recording ? 'true' : 'false');
    const label = recording ? 'Stop recording' : 'Record a voice message in any language';
    btn.setAttribute('aria-label', label); btn.title = label + ' (up to 60 seconds)';
    btn.disabled = !!session && session.phase !== 'recording';
  }

  let localAuto = null, localAutoKey = '';
  function isAuto() { return localAuto !== null && localAutoKey === settingKey() ? localAuto : autoSend(); }

  function release(s) {
    clearInterval(s.interval); clearTimeout(s.limit);
    if (s.stream) { s.stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* already stopped */ } }); s.stream = null; }
  }
  function cancelSession() {
    const s = session; session = null;
    if (s) {
      s.cancelled = true;
      try { if (s.recorder && s.recorder.state !== 'inactive') s.recorder.stop(); } catch { /* already stopped */ }
      release(s);
    }
  }
  function reset() { cancelSession(); draft = null; message = ''; retry = null; paint(); }

  function newSession() {
    const s = { key: h.key(), phase: 'starting', started: 0, chunks: [], stream: null, recorder: null, cancelled: false, limited: false, agent: h.agent() };
    session = s;
    if (!watch) watch = setInterval(() => {
      if (!h) return;
      const key = h.key();
      if (session && (session.key !== key || !h.visible())) {
        if (!h.visible() && session.key === key) { cancelSession(); message = 'Recording cancelled because you left the chat.'; }
        else { cancelSession(); message = ''; }
        paint();
      }
      if (retry && retry.key !== key) { retry = null; message = ''; paint(); }
      if (draft && draft.key !== key) draft = null;
      if (!session && !retry && !draft) { clearInterval(watch); watch = null; }
    }, 300);
    return s;
  }

  async function encodeWav(blob) {
    const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Offline && !Audio) throw new Error('This browser cannot process voice recordings.');
    const bytes = await blob.arrayBuffer();
    let ctx, audioCtx = false;
    try { ctx = Offline ? new Offline(1, 1, 16000) : (audioCtx = true, new Audio()); }
    catch { ctx = new Audio(); audioCtx = true; }
    let decoded;
    try {
      decoded = await new Promise((resolve, reject) => {
        try { const p = ctx.decodeAudioData(bytes, resolve, reject); if (p && p.catch) p.catch(reject); } catch (e) { reject(e); }
      });
    } finally { if (audioCtx) ctx.close().catch(() => {}); }
    const seconds = Math.min(MAX, decoded.duration);
    if (seconds < 0.2) throw new Error('The recording was too short. Tap the microphone and speak.');
    const length = Math.max(1, Math.floor(seconds * 16000));
    let samples;
    if (decoded.sampleRate === 16000) {
      samples = new Float32Array(length);
      for (let c = 0; c < decoded.numberOfChannels; c++) {
        const ch = decoded.getChannelData(c);
        for (let i = 0; i < length && i < ch.length; i++) samples[i] += ch[i] / decoded.numberOfChannels;
      }
    } else {
      const off = new Offline(1, length, 16000);
      const mono = off.createBuffer(1, decoded.length, decoded.sampleRate);
      const out = mono.getChannelData(0);
      for (let c = 0; c < decoded.numberOfChannels; c++) {
        const ch = decoded.getChannelData(c);
        for (let i = 0; i < ch.length; i++) out[i] += ch[i] / decoded.numberOfChannels;
      }
      const src = off.createBufferSource(); src.buffer = mono; src.connect(off.destination); src.start(0);
      samples = (await off.startRendering()).getChannelData(0);
    }
    const wav = new ArrayBuffer(44 + samples.length * 2), v = new DataView(wav);
    const str = (p, s) => { for (let i = 0; i < s.length; i++) v.setUint8(p + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) {
      const x = Math.max(-1, Math.min(1, samples[i]));
      v.setInt16(44 + i * 2, x < 0 ? x * 32768 : x * 32767, true);
    }
    const u = new Uint8Array(wav); let bin = '';
    for (let i = 0; i < u.length; i += 8192) bin += String.fromCharCode.apply(null, u.subarray(i, i + 8192));
    return btoa(bin);
  }

  async function upload(s, audio) {
    message = ''; paint();
    try {
      const body = { format: 'wav', audio };
      if (s.agent != null) body.agent_id = s.agent;
      const r = await h.api('/api/workplace/transcribe', body);
      if (s.cancelled || session !== s) return;
      if (s.key !== h.key()) { session = null; message = ''; paint(); return; }
      session = null;
      const text = String(r && r.text || '').trim();
      if (!text) { message = 'I didn’t hear any speech. Tap the microphone and try again.'; paint(); return; }
      const existing = h.get().trim();
      const full = existing ? existing + ' ' + text : text;
      draft = { key: s.key, language: r.language || '' };
      h.set(full);
      const lang = r.language_name || r.language || '';
      message = (s.limited ? 'Stopped at 60 seconds. ' : '') + (lang ? lang + ': ' : '') + 'edit the text if needed, then send.';
      paint();
      if (isAuto()) {
        if (!h.busy()) h.send(full);
        else { message = 'The transcript is ready. Wait for the current reply, then send.'; paint(); }
      } else if (!window.matchMedia || !window.matchMedia('(pointer:coarse)').matches) {
        const input = document.getElementById('wpIn'); if (input) input.focus();
      }
    } catch (e) {
      if (s.cancelled || session !== s) return;
      session = null;
      message = e && e.status === 413 ? 'The recording is too large. Record a shorter message.' : (e && e.message) || 'Could not transcribe the recording. Try again.';
      if (s.key === h.key() && (!e || !e.status || e.status >= 500)) retry = { key: s.key, audio };
      paint();
    }
  }

  function stop(limited) {
    const s = session;
    if (!s || s.phase !== 'recording') return;
    s.limited = !!limited; s.phase = 'processing';
    clearInterval(s.interval); clearTimeout(s.limit);
    try { if (s.recorder.state !== 'inactive') s.recorder.stop(); }
    catch { cancelSession(); message = 'Could not stop the recording. Please try again.'; }
    release(s);
    paint();
  }

  async function start() {
    retry = null; message = '';
    if (!h.signedIn()) { message = 'Sign in to use voice input.'; paint(); return; }
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
      message = 'Voice recording is not supported here. Open the app over HTTPS in an up-to-date browser.'; paint(); return;
    }
    const s = newSession(); paint();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
      s.stream = stream;
      if (s.cancelled || session !== s || s.key !== h.key()) { release(s); if (session === s) cancelSession(); paint(); return; }
      const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
      const mime = typeof MediaRecorder.isTypeSupported === 'function' ? types.find((t) => MediaRecorder.isTypeSupported(t)) : '';
      const options = { audioBitsPerSecond: 32000 };
      if (mime) options.mimeType = mime;
      let recorder;
      try { recorder = new MediaRecorder(stream, options); } catch { recorder = new MediaRecorder(stream); }
      s.recorder = recorder;
      recorder.ondataavailable = (e) => { if (e.data && e.data.size) s.chunks.push(e.data); };
      recorder.onerror = () => { if (session !== s) return; cancelSession(); message = 'The recording failed. Please try again.'; paint(); };
      recorder.onstop = async () => {
        release(s);
        if (s.cancelled || session !== s) return;
        try {
          const blob = new Blob(s.chunks, { type: recorder.mimeType || mime || 'audio/webm' });
          s.chunks = [];
          if (!blob.size) throw new Error('The recording is empty. Please try again.');
          const audio = await encodeWav(blob);
          if (s.cancelled || session !== s) return;
          await upload(s, audio);
        } catch (e) {
          if (s.cancelled || session !== s) return;
          session = null; message = (e && e.message) || 'Could not read the recording. Please try again.'; paint();
        }
      };
      recorder.start();
      s.phase = 'recording'; s.started = Date.now();
      s.limit = setTimeout(() => { if (session === s) stop(true); }, MAX * 1000);
      s.interval = setInterval(paint, 500);
      stream.getAudioTracks().forEach((t) => { t.onended = () => { if (session === s && s.phase === 'recording') stop(false); }; });
      paint();
    } catch (e) {
      release(s);
      if (s.cancelled || session !== s) return;
      session = null;
      message = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError') ? 'Microphone access is blocked. Allow it in your browser settings and try again.'
        : e && e.name === 'NotFoundError' ? 'No microphone was found.' : 'Could not start the microphone. Please try again.';
      paint();
    }
  }

  window.VoiceInput = {
    bind(adapter) {
      h = adapter;
      if (session && session.key !== h.key()) { cancelSession(); message = ''; }
      if (draft && draft.key !== h.key()) draft = null;
      if (retry && retry.key !== h.key()) { retry = null; message = ''; }
      const btn = document.getElementById('wpMic');
      if (btn) btn.onclick = () => {
        if (session) { if (session.phase === 'recording') stop(false); return; }
        start();
      };
      const input = document.getElementById('wpIn');
      if (input) input.addEventListener('input', () => { if (!input.value.trim()) { draft = null; if (!session) message = ''; paint(); } });
      paint();
    },
    active() { return !!session; },
    language() {
      if (!draft || !h) return '';
      return draft.key === h.key() ? draft.language : '';
    },
    clearDraft() { draft = null; if (!session) { message = ''; retry = null; } paint(); },
    // Exposed for conversion checks.
    encodeWav, reset
  };
  window.addEventListener('pagehide', () => cancelSession());
})();

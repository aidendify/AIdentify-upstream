// Lead nurture email (house workspace and any workspace with its own mailbox):
//   - which connected mailbox (smtp or gmail) a workspace can send its workflow and approved emails from,
//     whatever the server-wide EMAIL_PROVIDER is (other workspaces keep the server default)
//   - the optional From display name and reply-to of a workspace
//   - the unsubscribe footer and headers on workflow and approved emails, and the opt-out check before every send
// Settings live in one row per workspace, as_mailcfg:<email> = { from_name, reply_to }.
import { connectedList, connectorCredentials } from './connectors.js';
import { isEmail, noTrailingSlash } from './text.js';

const env = (k, d = '') => (process.env[k] ?? d).toString().trim();
export const mailCfgKey = (email) => 'as_mailcfg:' + email;
export const HOUSE_FROM_NAME = 'Phanindra from AIdentify';
const cleanName = (s) => String(s || '').replace(/["<>\r\n]/g, '').trim().slice(0, 80);
const parse = (v, d) => { try { return v ? JSON.parse(v) : d; } catch { return d; } };

export async function mailCfg(st, email) {
  return parse((await st.get(mailCfgKey(email)).catch(() => null))?.v, {}) || {};
}

// The mailbox a workspace sends its workflow and approved emails from: its "Send from" choice when that is smtp or gmail,
// else smtp, else gmail. '' when neither is connected (the usual server-wide path is used then).
export async function workspaceMailboxId(st, email) {
  const list = await connectedList(st, email).catch(() => []);
  const ids = ['smtp', 'gmail'].filter((id) => list.some((c) => c.id === id && c.via !== 'composio-account'));
  if (!ids.length) return '';
  const pick = String((await st.get('as_mailfrom:' + email).catch(() => null))?.v || '');
  return ids.includes(pick) ? pick : ids[0];
}

// → { fromName, replyTo }. Order: workspace setting, then from_name / reply_to saved on the mailbox connection,
// then for the house workspace (HOUSE_WORKSPACE_EMAIL) the default "Phanindra from AIdentify".
export async function workspaceSender(st, email, secret, mailboxId = '') {
  const cfg = await mailCfg(st, email);
  let conn = {};
  if (mailboxId && secret) conn = (await connectorCredentials(st, email, mailboxId, secret).catch(() => null)) || {};
  const house = env('HOUSE_WORKSPACE_EMAIL').toLowerCase();
  const fromName = cleanName(cfg.from_name) || cleanName(conn.from_name) || (house && house === String(email || '').toLowerCase() ? HOUSE_FROM_NAME : '');
  const rt = String(cfg.reply_to || conn.reply_to || '').trim();
  return { fromName, replyTo: isEmail(rt) ? rt : '' };
}

export const fromHeader = (name, address) => (name ? '"' + cleanName(name) + '" <' + address + '>' : address);

// Public base for links in email: APP_URL, else the app's own address.
export const linkBase = () => noTrailingSlash(env('APP_URL')) || 'https://app.aidentify.site';

export function unsubscribeHeaders(url) {
  return url ? { 'List-Unsubscribe': '<' + url + '>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : {};
}

// Short plain footer with the unsubscribe link. HTML emails get a small HTML line.
export function withUnsubscribeFooter(body, url, html = false) {
  if (!url || String(body).includes(url)) return body;
  if (html) return String(body) + '\n<p style="font-size:12px;color:#777;margin-top:24px">Don\'t want these emails? <a href="' + url + '">Unsubscribe</a></p>';
  return String(body) + '\n\n--\nDon\'t want these emails? Unsubscribe: ' + url;
}

// Addresses (comma separated) that opted out or are on this workspace's suppression list.
export async function blockedRecipients(st, email, to) {
  const { emailOptOutSet } = await import('./outreach.js');
  const set = await emailOptOutSet(st, email);
  return String(to || '').split(',').map((a) => a.trim().toLowerCase()).filter((a) => a && set.has(a));
}
export async function assertNotOptedOut(st, email, to, where = 'email') {
  const hit = await blockedRecipients(st, email, to);
  if (!hit.length) return;
  console.warn('Email not sent (' + where + ', workspace ' + email + '): ' + hit.join(', ') + ' opted out or is on the suppression list.');
  const e = new Error(hit.join(', ') + ' opted out, so nothing was sent.'); e.code = 'opted_out'; throw e;
}

// Tools: read-only access to the CRM leads of the caller's own workspace, the same data as GET /api/leads.
// Available to Chief of Staff and the CRM Agent, whether or not the business (clinic) profile is set up.
import { clip, parse } from './util.js';

export const canReadCrm = (ctx) => !ctx.untrusted && (!ctx.agent || ctx.agent.kind === 'crm');
const clean = (m) => String(m || '').replace(/\[\[mock:[\s\S]*?\]\]/g, ' ');

// Questions about the leads already in the user's own CRM. Public research and external CRMs are left alone.
export function isInternalCrm(message) {
  const t = clean(message);
  if (!/\b(crm|leads?|pipeline)\b/i.test(t)) return false;
  if (/\b(web|internet|online|competitors?|market|news|prospects?|prospecting|source|sourcing|generate|generation|find new|research|ideas|hubspot|salesforce|gohighlevel|ghl|zoho|pipedrive)\b/i.test(t)) return false;
  return /\b(my|our|crm|pipeline)\b/i.test(t) || /\bhow many\b[^?.!\n]*\bleads?\b/i.test(t) || /\b(list|show|summari[sz]e|count)\b[^?.!\n]*\b(leads)\b/i.test(t);
}

// A read-only question whose answer must come from the CRM itself.
export function isCrmReadQuestion(message) {
  if (!isInternalCrm(message)) return false;
  // remove prohibitions such as "Don't send anything or change anything."
  const t = clean(message).replace(/\b(?:don['’]?t|do not|never|without)\b[^.!?\n]*/gi, ' ');
  if (/\b(add|create|update|delete|remove|move|import|export|merge|assign|mark|edit|change|send|draft|write|reply|plan|strategy|campaign|suggest|improve|make|build)\b/i.test(t)) return false;
  if (/\bhow (?:do|can|should|would|to)\b/i.test(t)) return false;
  return /\b(how many|count|number of|total|summari[sz]e|summary|overview|list|show|which|report|breakdown|stages?|give me|tell me|check)\b/i.test(t);
}

const norm = (v) => String(v ?? '').trim().toLowerCase();
const tagsOf = (l) => Array.isArray(l && l.tags) ? l.tags.map(String) : [];
const filters = {
  stage: { type: 'string', description: 'Optional exact pipeline stage, for example "New Lead (Form / Chat)". Omit to include every stage. Use the stage name, not the status.' },
  tag: { type: 'string', description: 'Optional tag on the lead, for example "social". Omit to include every tag.' },
};

export const CRM_RULES = [
  '- CRM leads: whenever the user asks how many leads or contacts are in their CRM, to list or find their leads, or which pipeline stages they are in, call crm_pipeline_summary or list_leads first, in this turn. Chief of Staff can call these directly without delegating. These read the current workspace\'s CRM. search_my_data, read_connected_app, customer_activity and the public web are not the CRM lead list: an empty result from any of them does not mean the CRM is empty.',
  '- Never say there are 0 leads, no leads or no data unless crm_pipeline_summary or list_leads actually returned 0 in this turn. If a filtered result is 0, say only that no leads match that filter, and check without the filter before describing the whole CRM. If the tool returns an error, say the CRM could not be read; never report 0. Pipeline stage and lead status are different fields; count pipeline stages with by_stage.',
  '- Questions about the user\'s own data: use this workspace\'s own records only. Do not use web_search, read_webpage or the browser for them unless the user explicitly asks for public or external information. Do not check connected apps either unless the user asks about an external app.',
].join('\n');

function countStages(list, configured) {
  const counts = new Map();
  for (const s of configured) counts.set(String(s), 0);
  for (const l of list) {
    const s = String((l && l.stage) || '') || 'No stage';
    counts.set(s, (counts.get(s) || 0) + 1);
  }
  return [...counts].map(([stage, count]) => ({ stage: clip(stage, 80), count }));
}

function compactLead(l) {
  const o = { id: l.id, name: clip(l.name || '', 160), stage: clip(l.stage || '', 80), status: clip(l.status || '', 40) };
  for (const [k, n] of [['company', 120], ['email', 200], ['phone', 40], ['source', 60], ['score', 20]]) if (l[k]) o[k] = clip(l[k], n);
  const tg = tagsOf(l); if (tg.length) o.tags = tg.slice(0, 20).map((x) => clip(x, 40));
  return o;
}

// keep the JSON whole: the tool loop cuts results at 12,000 characters
function fit(out) {
  let s = JSON.stringify(out);
  while (s.length > 11000 && out.business_crm && Array.isArray(out.business_crm.leads) && out.business_crm.leads.length) {
    out.business_crm.leads.pop(); s = JSON.stringify(out);
  }
  while (s.length > 11000 && Array.isArray(out.leads) && out.leads.length) {
    out.leads.pop(); out.returned = out.leads.length; out.has_more = true;
    out.next_offset = out.offset + out.leads.length;
    s = JSON.stringify(out);
  }
  return s;
}

export function crmReadTools(rt) {
  const { st, email, steps } = rt;
  if (!canReadCrm(rt)) return [];
  const state = rt.crmState;

  // Some accounts also keep leads in the separate business-app CRM. Show those separately, read-only.
  async function businessCrm(f, includeLeads, limit) {
    try {
      const c = parse((await st.get('as_clinic:' + email))?.v, null);
      if (!c || typeof c !== 'object' || !c.role || !Array.isArray(c.leads) || !c.leads.length) return null;
      const { cfgOf, stagesFor } = await import('../flow.js');
      const names = Object.fromEntries(stagesFor(cfgOf(c)));
      const all = c.leads.filter(Boolean);
      const stageOf = (l) => String(names[l.stage] || l.stage || 'No stage');
      const list = all.filter((l) => (!f.stage || norm(stageOf(l)) === norm(f.stage) || norm(l.stage) === norm(f.stage))
        && (!f.tag || tagsOf(l).some((t) => norm(t) === norm(f.tag)))
        && (!f.query || [l.name, l.email, l.phone, l.company].some((v) => norm(v).includes(norm(f.query)))));
      const counts = new Map();
      for (const l of list) { const s = clip(stageOf(l), 80); counts.set(s, (counts.get(s) || 0) + 1); }
      const out = {
        note: 'This workspace also has a separate business-app CRM. Report it separately and do not add the two together, because the same person may be in both.',
        workspace_total: all.length, total: list.length, by_stage: [...counts].slice(0, 30).map(([stage, count]) => ({ stage, count })),
      };
      if (includeLeads) out.leads = list.slice(0, Math.min(limit, 10)).map((l) => ({ id: l.id, name: clip(l.name, 100), stage: clip(stageOf(l), 80), ...(l.phone ? { phone: clip(l.phone, 40) } : {}), ...(l.email ? { email: clip(l.email, 200) } : {}) }));
      return out;
    } catch (e) {
      return { error: 'The separate business-app CRM could not be read. Do not say that it has no leads.' };
    }
  }

  async function read(kind, input) {
    const i = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const f = {};
    for (const k of ['stage', 'tag', 'query']) {
      const v = k === 'query' ? (i.query ?? i.q) : i[k];
      if (v == null || v === '') continue;
      if (typeof v !== 'string') throw new Error(k + ' must be text.');
      if (v.trim()) f[k] = v.trim();
    }
    if (!email) throw new Error('No workspace for this run.');
    const { readCrm } = await import('../leads.js');
    const listMode = kind === 'list';
    const limit = listMode ? Math.min(50, Math.max(1, Math.floor(Number(i.limit)) || 20)) : 1;
    const offset = listMode ? Math.max(0, Math.floor(Number(i.offset)) || 0) : 0;
    const r = await readCrm(st, email, { stage: f.stage, tag: f.tag, q: f.query, limit, offset });
    const out = {
      source: 'CRM of the current workspace',
      workspace_total: r.allTotal,
      total: r.matched.length,
      filters: f,
      by_stage: countStages(r.matched, r.stages).slice(0, 60),
    };
    if (listMode) {
      out.offset = offset;
      out.leads = r.page.map(compactLead);
      out.returned = out.leads.length;
      out.has_more = offset + out.leads.length < r.matched.length;
      if (out.has_more) out.next_offset = offset + out.leads.length;
    } else {
      const statuses = new Map();
      for (const l of r.matched) { const s = clip(l.status || 'No status', 40); statuses.set(s, (statuses.get(s) || 0) + 1); }
      out.by_status = [...statuses].slice(0, 20).map(([status, count]) => ({ status, count }));
    }
    const business = await businessCrm(f, listMode, limit);
    if (business) out.business_crm = business;
    if (r.matched.length === 0) {
      out.message = r.allTotal === 0
        ? 'This workspace CRM returned 0 leads.'
        : 'No leads match these filters. The workspace CRM still has ' + r.allTotal + ' leads in total. Call again without filters to see them.';
      if (business && (business.workspace_total > 0 || business.error)) out.message += ' Check business_crm as well before saying the user has no leads.';
    }
    state.results.push({ kind, filtered: Object.keys(f).length > 0, data: out });
    steps.push({ k: 'records', t: listMode ? 'Listed CRM leads' : 'Read CRM pipeline summary' });
    return out;
  }

  const run = (kind) => async (input) => {
    try { return fit(await read(kind, input)); }
    catch (e) { return 'Error: the CRM could not be read (' + clip(e && e.message, 200) + '). This is not an empty CRM. Tell the user the CRM could not be checked and never report 0 leads because of this error.'; }
  };

  const tools = [
    { name: 'crm_pipeline_summary', description: 'Count the leads in the user\'s own CRM and show how many are in each pipeline stage. Use this first for any question like "how many leads do I have", "summarise my CRM" or "show my pipeline". Call with no arguments {} for the whole CRM. Optional stage and tag filters. Read-only. Counts every lead in this workspace, not only a sample.',
      schema: { type: 'object', properties: { ...filters }, required: [] }, run: run('summary') },
    { name: 'list_leads', description: 'List or find the existing leads and contacts in the user\'s own CRM, newest first, with their pipeline stage, status and tags. Filter by stage and/or tag, or search by name, email, phone, company or notes. Returns the total matching count and counts by stage. Read-only.',
      schema: { type: 'object', properties: { ...filters,
        query: { type: 'string', description: 'Optional text to search for: a name, email, phone, company or note. Omit to list all leads.' },
        limit: { type: 'integer', description: 'How many leads to return, 1 to 50 (default 20). Does not change the total count.' },
        offset: { type: 'integer', description: 'How many leads to skip, for the next page (default 0).' } }, required: [] }, run: run('list') },
  ];
  state.fallback = async () => {
    try { return crmAnswer(await read('summary', {})); }
    catch (e) { return crmAnswer(null); }
  };
  return tools;
}

// Plain answer built from a CRM tool result, used when a model answered a CRM question without reading the CRM.
export function crmAnswer(d) {
  if (!d) return 'I could not read your CRM right now, so I cannot say how many leads are in it. Please try again.';
  const n = (x) => x + ' lead' + (x === 1 ? '' : 's');
  const lines = ['Your CRM has **' + n(d.total) + '**.'];
  const used = d.by_stage.filter((s) => s.count > 0);
  if (used.length) lines.push('', ...used.map((s) => '- ' + s.stage + ': ' + s.count));
  const empty = d.by_stage.filter((s) => s.count === 0).map((s) => s.stage);
  if (empty.length) lines.push('', 'No leads in: ' + empty.join(', ') + '.');
  const b = d.business_crm;
  if (b && b.error) lines.push('', b.error);
  else if (b) {
    lines.push('', 'Your separate business-app CRM has ' + n(b.total) + ':');
    for (const s of b.by_stage) lines.push('- ' + s.stage + ': ' + s.count);
  }
  return lines.join('\n');
}

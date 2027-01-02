import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aaas-crm-read-'));
process.env.DATA_DIR = dir;
process.env.AI_PROVIDER = 'openrouter';
process.env.AI_MOCK = 'off';
process.env.OPENROUTER_API_KEY = 'test-openrouter-key';
process.env.OPENROUTER_BASE_URL = 'https://model.test/api/v1';
process.env.AI_MODEL_CHEAP = 'google/gemini-3-flash-preview';
process.env.AI_FALLBACKS_CHEAP = 'openrouter:google/gemini-3-flash-preview';
delete process.env.WEB_SEARCH;
const realFetch = globalThis.fetch;
globalThis.fetch = async () => { throw new Error('Network is disabled in this test'); };
const { runAgent } = await import('../lib/orchestrator.js');
const { leadRoutes } = await import('../lib/leads.js');
const { crmReadTools, isInternalCrm, isCrmReadQuestion } = await import('../lib/tools/crm-read.js');
const { RISK_OF } = await import('../lib/tools/registry.js');
after(() => { globalThis.fetch = realFetch; fs.rmSync(dir, { recursive: true, force: true }); });

const QUESTION = "Summarise how many leads are in my CRM and which pipeline stages they are in. Don't send anything or change anything.";
const STAGES = ['New Lead (Form / Chat)', 'Signed Up (Not Activated)', 'Activated (Trial)', 'Credits Low / Empty', 'Paid Customer', 'Cold / Long-Term Nurture'];
const HOUSE = 'house@example.com', OTHER = 'other@example.com';

function fixture() {
  const m = new Map(), writes = [];
  const crm = { id: 1, kind: 'crm', name: 'CRM Agent', label: 'CRM', recs: [], kb: [], db: { stages: STAGES,
    lead: Array.from({ length: 12 }, (_, i) => ({ id: i + 1, first_name: 'Lead' + (i + 1), last_name: 'House', email: 'lead' + (i + 1) + '@example.com', status: 'New', stage: STAGES[0], tags: i < 4 ? ['test'] : ['website'], at: i + 1 })) } };
  m.set('as_data:' + HOUSE, JSON.stringify({ agents: [crm], rev: 1 }));
  m.set('as_data:' + OTHER, JSON.stringify({ agents: [{ id: 9, kind: 'crm', name: 'CRM Agent', db: { lead: [{ id: 1, first_name: 'OtherSecret', stage: STAGES[4], tags: ['test'], at: 1 }] } }], rev: 1 }));
  const st = { get: async (k) => m.has(k) ? { v: m.get(k) } : null, put: async (k, v) => { writes.push(k); if (v == null) m.delete(k); else m.set(k, v); },
    all: async () => [...m].map(([k, v]) => ({ k, v })), list: async () => [...m].map(([k, v]) => ({ k, v })) };
  return { m, st, writes };
}

// A scripted model behind a stubbed network: no request leaves the test.
async function withModel(script, fn) {
  const seen = [];
  let n = 0;
  globalThis.fetch = async (url, opts) => {
    if (!String(url).startsWith('https://model.test/')) throw new Error('Unexpected network request: ' + String(url));
    const body = JSON.parse(opts.body);
    const system = String((body.messages.find((x) => x.role === 'system') || {}).content || '');
    const tools = (body.tools || []).map((t) => t.function);
    const results = body.messages.filter((x) => x.role === 'tool').map((x) => String(x.content));
    const who = system.startsWith('You are Chief of Staff') || system.includes('You are Chief of Staff,') ? 'chief' : 'crm';
    const turn = { who, system, tools, results, names: tools.map((t) => t.name) };
    seen.push(turn);
    const out = script(turn);
    const message = out.calls
      ? { role: 'assistant', content: null, tool_calls: out.calls.map(([name, args]) => ({ id: 'c' + (++n), type: 'function', function: { name, arguments: JSON.stringify(args || {}) } })) }
      : { role: 'assistant', content: out.text };
    return new Response(JSON.stringify({ choices: [{ message, finish_reason: out.calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try { return await fn(seen); }
  finally { globalThis.fetch = async () => { throw new Error('Network is disabled in this test'); }; }
}

function run(f, message = QUESTION, extra = {}) {
  const email = extra.email || HOUSE;
  let data = null; try { data = JSON.parse(f.m.get('as_data:' + email)); } catch {}
  return runAgent({ st: f.st, email, userName: 'Owner', data: data || { agents: [] }, agent: null, message, history: [], tz: 'Asia/Kolkata', mode: 'chat',
    secret: async () => 'test-secret', wpSearch: async () => [], wpChunks: () => [], ...extra });
}
const call = (name, args = {}) => ({ calls: [[name, args]] });

test('Chief delegates the CRM question and the CRM Agent reads the same 12 leads as /api/leads', async () => {
  const f = fixture();
  let summary = null;
  await withModel((t) => {
    if (t.who === 'chief') {
      if (!t.results.length) return call('ask_agent', { agent_id: 1, task: 'Count the leads and group them by stage for this request.' });
      return { text: t.results[0] };
    }
    if (!t.results.length) {
      assert.ok(t.names.includes('crm_pipeline_summary'), 'CRM Agent has the summary tool');
      assert.ok(t.names.includes('list_leads'), 'CRM Agent has the list tool');
      assert.match(t.system, /call crm_pipeline_summary or list_leads first/);
      assert.doesNotMatch(t.system, /Your speciality: Research:/);
      return call('crm_pipeline_summary');
    }
    summary = JSON.parse(t.results[0]);
    return { text: 'There are ' + summary.total + ' leads, all in ' + summary.by_stage[0].stage + '.' };
  }, async (seen) => {
    const r = await run(f);
    assert.match(r.answer, /12 leads/);
    for (const t of seen) {
      assert.ok(t.names.includes('crm_pipeline_summary'));
      assert.ok(!t.names.includes('web_search'), 'no web search for the user own CRM');
      assert.ok(!t.names.includes('read_webpage'));
    }
    assert.equal(r.approvals.length, 0);
  });
  const api = await leadRoutes({ method: 'GET', pathname: '/api/leads', query: new URLSearchParams('limit=200'), st: f.st, email: HOUSE });
  assert.equal(summary.total, 12);
  assert.equal(summary.total, api.total);
  assert.deepEqual(summary.by_stage, STAGES.map((stage, i) => ({ stage, count: i === 0 ? 12 : 0 })));
  assert.equal(summary.business_crm, undefined);
  assert.deepEqual(f.writes, []);
});

test('Chief can read the CRM directly; filters match /api/leads and stay inside the workspace', async () => {
  const f = fixture();
  const data = JSON.parse(f.m.get('as_data:' + HOUSE));
  data.agents[0].db.lead[0].stage = STAGES[4];
  f.m.set('as_data:' + HOUSE, JSON.stringify(data));
  await withModel((t) => {
    if (!t.results.length) return { calls: [
      ['crm_pipeline_summary', {}],
      ['list_leads', { stage: STAGES[0].toLowerCase(), tag: 'TEST' }],
      ['list_leads', { limit: 5, offset: 10, email: OTHER, workspace: OTHER }],
      ['crm_pipeline_summary', { stage: 'Does not exist' }],
    ] };
    const [sum, filtered, page, none] = t.results.map((x) => JSON.parse(x));
    assert.equal(sum.total, 12);
    assert.equal(sum.by_stage[0].count, 11);
    assert.equal(sum.by_stage.find((s) => s.stage === STAGES[4]).count, 1);
    assert.equal(filtered.total, 3);
    assert.ok(filtered.leads.every((l) => l.stage === STAGES[0] && l.tags.includes('test')));
    assert.equal(page.total, 12);
    assert.equal(page.leads.length, 2);
    assert.equal(page.has_more, false);
    assert.equal(none.total, 0);
    assert.equal(none.workspace_total, 12);
    assert.match(none.message, /still has 12/);
    for (const x of t.results) assert.ok(!x.includes('OtherSecret'));
    return { text: 'There are 12 leads: 11 new and 1 paid.' };
  }, async () => { const r = await run(f); assert.match(r.answer, /12 leads/); });

  for (const [email, expected] of [[HOUSE, 3], [OTHER, 1]]) {
    const args = { tag: 'test', ...(email === HOUSE ? { stage: STAGES[0] } : {}) };
    const state = { results: [] };
    const tools = crmReadTools({ st: f.st, email, agent: null, steps: [], crmState: state });
    const got = JSON.parse(await tools.find((t) => t.name === 'list_leads').run(args));
    const api = await leadRoutes({ method: 'GET', pathname: '/api/leads', query: new URLSearchParams(args), st: f.st, email });
    assert.equal(got.total, expected);
    assert.deepEqual(got.leads.map((l) => l.name), api.leads.map((l) => l.name));
  }
  assert.equal(RISK_OF.crm_pipeline_summary, 'read');
  assert.equal(RISK_OF.list_leads, 'read');
  assert.deepEqual(f.writes, []);
});

test('a model that skips the CRM and claims zero is corrected from the CRM, without web search', async () => {
  const f = fixture();
  await withModel((t) => {
    if (t.who === 'chief') return t.results.length ? { text: 'The CRM has 0 leads.' } : call('ask_agent', { agent_id: 1, task: 'Find out how many there are.' });
    if (!t.results.length) return { calls: [['search_my_data', { query: 'leads' }], ['read_connected_app', { request: 'leads' }], ['web_search', { query: 'CRM leads' }]] };
    assert.match(t.results[0], /use crm_pipeline_summary or list_leads/);
    assert.match(t.results[2], /Not searched/);
    return { text: 'The CRM has 0 leads.' };
  }, async () => {
    const r = await run(f);
    assert.match(r.answer, /Your CRM has [*][*]12 leads/);
    assert.ok(r.answer.includes('New Lead (Form / Chat): 12'));
    assert.ok(!r.steps.some((s) => s.k === 'web'));
    assert.equal(r.steps.filter((s) => s.t.endsWith('Read CRM pipeline summary')).length, 1);
  });
  assert.deepEqual(f.writes, []);
});

test('an empty CRM reports zero, and a read error is never reported as zero', async () => {
  const f = fixture();
  f.m.set('as_data:' + HOUSE, JSON.stringify({ agents: [] }));
  await withModel(() => ({ text: 'I do not know.' }), async () => {
    const r = await run(f);
    assert.match(r.answer, /0 leads/);
  });
  f.m.set('as_data:' + HOUSE, '{broken');
  await withModel(() => ({ text: 'There are 0 leads.' }), async () => {
    const r = await run(f);
    assert.match(r.answer, /could not read your CRM/);
    assert.doesNotMatch(r.answer, /0 leads/);
  });
  const get = f.st.get;
  f.st.get = async (k) => { if (k === 'as_data:' + HOUSE) throw new Error('storage unavailable'); return get(k); };
  const tools = crmReadTools({ st: f.st, email: HOUSE, agent: null, steps: [], crmState: { results: [] } });
  assert.match(await tools[0].run({}), /could not be read.*not an empty CRM/);
});

test('CRM access is limited to Chief and the CRM Agent, and public research still has web search', async () => {
  const f = fixture();
  await withModel((t) => {
    assert.ok(!t.names.includes('crm_pipeline_summary'));
    assert.ok(!t.names.includes('list_leads'));
    return { text: 'Done looking.' };
  }, async () => {
    await run(f, QUESTION, { agent: { id: 2, name: 'Research Agent', kind: 'research', tools: [] } });
    await run(f, QUESTION, { untrusted: true });
  });
  await withModel((t) => {
    assert.ok(t.names.includes('web_search'));
    return { text: 'Here is what I found.' };
  }, async () => { await run(f, 'Search the web for competitors and how they generate leads.'); });

  assert.equal(isCrmReadQuestion(QUESTION), true);
  assert.equal(isCrmReadQuestion('How many leads do I have?'), true);
  assert.equal(isCrmReadQuestion('List my leads tagged test'), true);
  assert.equal(isCrmReadQuestion('Add a new lead to my CRM'), false);
  assert.equal(isInternalCrm('Find new leads for my business on the web'), false);
});

test('a separate business-app CRM is shown separately instead of implying the user has nothing', async () => {
  const f = fixture();
  f.m.set('as_data:' + HOUSE, JSON.stringify({ agents: [] }));
  f.m.set('as_clinic:' + HOUSE, JSON.stringify({ role: 'dental', leads: [{ id: 1, name: 'Business Person', stage: 'new' }] }));
  const tools = crmReadTools({ st: f.st, email: HOUSE, agent: null, steps: [], crmState: { results: [] } });
  const r = JSON.parse(await tools[0].run({}));
  assert.equal(r.total, 0);
  assert.equal(r.business_crm.total, 1);
  assert.deepEqual(r.business_crm.by_stage, [{ stage: 'New enquiry', count: 1 }]);
  assert.match(r.message, /Check business_crm/);
  assert.deepEqual(f.writes, []);
});

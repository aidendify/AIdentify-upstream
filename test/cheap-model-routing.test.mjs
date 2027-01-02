import test, { beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aaas-tier-'));
const { runWithTools, complete, attemptPlan, resolveModel, resolveAgentRun, aiScope, stripToolText } = await import('../lib/llm.js');
const { runAgent } = await import('../lib/orchestrator.js');
const { validate } = await import('../lib/settings.js');

const CHEAP = 'google/gemini-3-flash-preview', MINI = 'openai/gpt-5-mini', DEEP = 'deepseek/deepseek-chat-v3.1', STRONG = 'anthropic/claude-sonnet-4.5';
const KEYS = ['AI_PROVIDER','AI_MOCK','ANTHROPIC_API_KEY','OPENROUTER_API_KEY','AWS_BEARER_TOKEN_BEDROCK','OPENAI_API_KEY','XAI_API_KEY','GOOGLE_AI_API_KEY','OLLAMA_BASE_URL','AI_FALLBACKS','AI_FALLBACKS_CHEAP','AI_FALLBACKS_STRONG','AI_MODEL_CHEAP','AI_MODEL_STRONG','AI_ALLOW_AGENT_MODELS','AGENT_TIER_DEFAULT','OPENROUTER_MODEL'];
const originalFetch = globalThis.fetch, originalError = console.error;
let seen = [], handler;
const reply = (message) => new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', ...message } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } });
const tool = (args, name = 'lookup', id = 'c1') => ({ tool_calls: [{ id, type: 'function', function: { name, arguments: args } }], content: null });
const tools = [{ name: 'lookup', description: 'Look something up', schema: { type: 'object', properties: { q: { type: 'string' } } } }];
const run = (o = {}) => runWithTools({ system: 's', history: [{ role: 'user', text: 'hi' }], tools, exec: async () => 'found', ...o });
const models = (plan) => plan.map((x) => x.model);
const own = (model, fn, provider = 'openrouter') => aiScope({ byok: { provider, key: 'customer-key', model } }, fn);

beforeEach(() => {
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, {
    AI_PROVIDER: 'openrouter', OPENROUTER_API_KEY: 'or', OPENROUTER_MODEL: STRONG,
    AI_MODEL_CHEAP: CHEAP, AI_MODEL_STRONG: STRONG,
    AI_FALLBACKS: 'openrouter:' + STRONG,
    AI_FALLBACKS_CHEAP: 'openrouter:' + MINI + ',openrouter:' + DEEP,
    AI_FALLBACKS_STRONG: 'openrouter:' + STRONG + ',openrouter:' + MINI,
  });
  seen = []; handler = () => reply({ content: 'ok' });
  globalThis.fetch = async (url, opt) => { const body = JSON.parse(opt.body); seen.push({ ...body, url: String(url) }); return handler(body, seen.length); };
  console.error = () => {};
});
after(() => { globalThis.fetch = originalFetch; console.error = originalError; });

test('cheap and unspecified calls use cheap models only, even with other providers configured', () => {
  assert.equal(resolveModel(), CHEAP);
  assert.equal(resolveModel({ tier: 'cheap' }), CHEAP);
  process.env.AGENT_TIER_DEFAULT = 'strong';
  assert.equal(resolveModel(), CHEAP);
  assert.deepEqual(models(attemptPlan(CHEAP, 'cheap')), [CHEAP, MINI, DEEP]);
  process.env.ANTHROPIC_API_KEY = 'an'; process.env.AWS_BEARER_TOKEN_BEDROCK = 'bk';
  process.env.AI_PROVIDER = 'anthropic';
  assert.deepEqual(attemptPlan(CHEAP), [CHEAP, MINI, DEEP].map((model) => ({ provider: 'openrouter', model })));
  assert.deepEqual(models(attemptPlan('openrouter:' + CHEAP, 'cheap')), [CHEAP, MINI, DEEP]);
  delete process.env.AI_MODEL_CHEAP;
  assert.equal(resolveModel(), 'openrouter:' + MINI);
  assert.deepEqual(models(attemptPlan(resolveModel())), [MINI, DEEP]);
});

test('strong calls use strong fallbacks; tiers fall back to legacy AI_FALLBACKS independently', () => {
  assert.equal(resolveModel({ tier: 'strong' }), STRONG);
  assert.deepEqual(models(attemptPlan(STRONG, 'strong')), [STRONG, MINI]);
  delete process.env.AI_FALLBACKS_STRONG;
  assert.deepEqual(models(attemptPlan(MINI, 'strong')), [MINI, STRONG]);
  assert.deepEqual(models(attemptPlan(CHEAP, 'cheap')), [CHEAP, MINI, DEEP]);
  delete process.env.AI_FALLBACKS_CHEAP;
  assert.deepEqual(models(attemptPlan(CHEAP, 'cheap')), [CHEAP, STRONG]);
});

test('stored agent models and tiers are ignored on the platform key unless AI_ALLOW_AGENT_MODELS=1', () => {
  const agent = { id: 1, name: 'Desk', kind: 'custom', model: STRONG, tier: 'strong' };
  assert.deepEqual(resolveAgentRun(null), { model: CHEAP, tier: 'cheap' });
  assert.deepEqual(resolveAgentRun(agent), { model: CHEAP, tier: 'cheap' });
  assert.deepEqual(resolveAgentRun(agent, 'strong'), { model: CHEAP, tier: 'cheap' });
  assert.equal(resolveModel({ agentModel: STRONG }), CHEAP);
  process.env.AI_ALLOW_AGENT_MODELS = '1';
  assert.deepEqual(resolveAgentRun(agent), { model: STRONG, tier: 'strong' });
  assert.deepEqual(resolveAgentRun({ ...agent, model: MINI, tier: 'cheap' }), { model: MINI, tier: 'cheap' });
});

test('BYOK keeps the customer model and never uses the platform key', async () => {
  await own('openai/gpt-5', async () => {
    assert.equal(resolveModel(), '');
    assert.equal(resolveModel({ tier: 'strong' }), '');
    const r = resolveAgentRun(null);
    assert.equal(r.model, '');
    assert.deepEqual(models(attemptPlan(r.model, r.tier)), ['', STRONG]);
    await run();
    assert.equal(seen[0].model, 'openai/gpt-5');
    assert.equal(resolveAgentRun({ model: MINI }).model, MINI);
  });
  await own('', async () => {
    assert.equal(resolveAgentRun(null).model, CHEAP);
    seen = []; handler = () => new Response('down', { status: 500 });
    await assert.rejects(run());
    assert.ok(seen.every((x) => x.url.includes('openrouter')));
  });
  await own('gpt-4.1', async () => {
    seen = []; handler = () => new Response('down', { status: 500 });
    await assert.rejects(complete('hi'));
    assert.equal(seen.length, 1);
    assert.equal(seen[0].model, 'gpt-4.1');
    assert.ok(seen[0].url.includes('api.openai.com'));
  }, 'openai');
});

test('calls without a model or tier are cheap; strong calls use their own fallbacks', async () => {
  handler = (b, n) => n === 1 ? new Response('down', { status: 500 }) : reply({ content: 'ok' });
  await run();
  assert.deepEqual(seen.map((x) => x.model), [CHEAP, MINI]);
  seen = []; await complete('hi');
  assert.deepEqual(seen.map((x) => x.model), [CHEAP, MINI]);
  seen = []; handler = () => new Response('down', { status: 500 });
  await assert.rejects(complete('hi', { tier: 'strong' }));
  assert.deepEqual(seen.map((x) => x.model), [STRONG, MINI]);
  seen = []; await assert.rejects(run());
  assert.deepEqual(seen.map((x) => x.model), [CHEAP, MINI, DEEP]);
});

test('empty answers and malformed tool calls move to the next cheap model without running bad tools', async () => {
  const bad = [
    { content: '' },
    { content: null },
    { content: '<tool_call>{"name":"lookup"}</tool_call>' },
    { content: '<｜DSML｜tool_calls>broken' },
    { content: '{"name":"lookup","arguments":{"q":"x"}}' },
    tool('{bad json'),
    tool('[]'),
    tool('null'),
    tool('{}', ''),
    { content: null, tool_calls: 'broken' },
  ];
  for (const first of bad) {
    seen = []; let executed = 0;
    handler = (b) => b.model === CHEAP ? reply(first) : b.model === MINI ? reply({ content: '' }) : reply({ content: 'backup answer' });
    const r = await run({ exec: async () => { executed++; return 'found'; } });
    assert.equal(r.text, 'backup answer', JSON.stringify(first));
    assert.deepEqual(seen.map((x) => x.model), [CHEAP, MINI, DEEP]);
    assert.equal(executed, 0);
  }
  seen = []; handler = (b) => reply({ content: b.model === CHEAP ? ' ' : 'completed' });
  const c = await complete('hi');
  assert.equal(c.text, 'completed');
  assert.deepEqual(c.failed, ['openrouter:' + CHEAP]);
  seen = []; handler = () => reply({ content: '' });
  await assert.rejects(complete('hi'), /empty answer/);
  assert.deepEqual(seen.map((x) => x.model), [CHEAP, MINI, DEEP]);
});

test('Gemini, GPT and DeepSeek tool and text variants work', async () => {
  const variants = [
    { content: null, tool_calls: [{ id: 'g1', type: 'function', function: { name: 'lookup', arguments: { q: 'x' } }, extra_content: { google: { thought_signature: 'sig' } } }] },
    tool('{"q":"x"}'),
    { content: [{ type: 'text', text: 'Checking' }], function_call: { name: 'lookup', arguments: '{"q":"x"}' } },
    { content: null, tool_calls: [{ type: 'function', function: { name: 'lookup', arguments: { q: 'x' } } }] },
  ];
  for (const first of variants) {
    seen = []; const inputs = [];
    handler = (b, n) => n === 1 ? reply(first) : reply({ content: [{ type: 'text', text: 'Done' }, { type: 'reasoning', text: 'hidden' }] });
    const r = await run({ exec: async (name, input) => { inputs.push(input); return 'found'; } });
    assert.equal(r.text, 'Done');
    assert.deepEqual(inputs, [{ q: 'x' }]);
    const assistant = seen[1].messages.find((m) => m.role === 'assistant' && m.tool_calls);
    const result = seen[1].messages.find((m) => m.role === 'tool');
    assert.equal(typeof assistant.tool_calls[0].function.arguments, 'string');
    assert.equal(result.tool_call_id, assistant.tool_calls[0].id);
    if (first.tool_calls?.[0]?.extra_content) assert.deepEqual(assistant.tool_calls[0].extra_content, first.tool_calls[0].extra_content);
  }
  assert.equal(stripToolText('Answer <tool_calls>x</tool_calls><tool_code>y</tool_code><function_call>z</function_call>'), 'Answer');
  assert.equal(stripToolText('Answer <function=lookup>x</function>'), 'Answer');
  assert.equal(stripToolText('Normal answer with {"name":"lookup"}'), 'Normal answer with {"name":"lookup"}');
});

test('a failure after a tool ran continues on the next cheap model without repeating the tool', async () => {
  let executed = 0;
  handler = (b) => {
    if (b.model !== CHEAP) return reply({ content: 'Finished from saved result' });
    return b.messages.some((m) => m.role === 'tool') ? reply({ content: '' }) : reply(tool('{"q":"x"}'));
  };
  const r = await run({ exec: async () => { executed++; return 'found'; } });
  assert.equal(r.text, 'Finished from saved result');
  assert.equal(executed, 1);
  assert.deepEqual(seen.map((x) => x.model), [CHEAP, CHEAP, MINI]);
  assert.equal(seen[2].messages.find((m) => m.role === 'tool').content, 'found');
});

test('Chief of Staff and stored agents run on cheap models; stopping on a tool keeps an empty reply valid', async () => {
  const memStore = () => { const m = new Map(); return { get: async (k) => m.has(k) ? { v: m.get(k) } : null, put: async (k, v) => { if (v == null) m.delete(k); else m.set(k, v); }, all: async () => [...m].map(([k, v]) => ({ k, v })), list: async () => [...m].map(([k, v]) => ({ k, v })) }; };
  const agent = { id: 1, name: 'Desk', kind: 'custom', model: STRONG, tier: 'strong' };
  for (const a of [null, agent]) {
    seen = [];
    handler = (b) => b.model === CHEAP ? reply({ content: '' }) : reply({ content: 'Agent answer' });
    const r = await runAgent({ st: memStore(), email: 'tier@example.com', userName: 'Test', data: { agents: [agent] }, agent: a, message: 'Hello', history: [], tz: 'Asia/Kolkata', mode: 'chat', secret: async () => 'secret', wpSearch: async () => [], wpChunks: () => [] });
    assert.equal(r.answer, 'Agent answer');
    assert.deepEqual(seen.map((x) => x.model), [CHEAP, MINI]);
  }
  seen = []; handler = () => reply(tool('{}'));
  const stopped = await run({ stop: () => true });
  assert.equal(stopped.stopped, true);
  assert.equal(seen.length, 1);
});

test('Settings validates the new per-tier fallback lists', () => {
  for (const k of ['AI_FALLBACKS_CHEAP', 'AI_FALLBACKS_STRONG']) {
    assert.equal(validate(k, 'openrouter:' + MINI), 'openrouter:' + MINI);
    assert.throws(() => validate(k, MINI), /Fallbacks/);
  }
  assert.equal(validate('AI_ALLOW_AGENT_MODELS', '1'), '1');
});

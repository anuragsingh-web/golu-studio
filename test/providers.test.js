const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const openai = require('../lib/openai');
const xai = require('../lib/xai');
const AI = require('../lib/ai');
const studio = require('../lib/studio');
const { upsertEnv, loadEnv } = require('../lib/env');
const setup = require('../lib/setup');
const { friendlyNote } = require('../lib/sync-ratings');

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
function mockFetch(handler) {
  const calls = [];
  const prev = global.fetch;
  global.fetch = async (url, opts = {}) => {
    const call = {
      url: String(url),
      method: opts.method || 'GET',
      headers: opts.headers || {},
      body: opts.body ? JSON.parse(opts.body) : null,
    };
    calls.push(call);
    return handler(call, calls);
  };
  return { calls, restore: () => { global.fetch = prev; } };
}
function chatOk(text = 'OK') {
  return jsonResponse({ choices: [{ message: { content: text } }] });
}

test('owner default stays the Cursor CLI, and demo mode does not call the network', async () => {
  const prevProvider = process.env.AI_PROVIDER;
  const prevMock = process.env.MOCK;
  delete process.env.AI_PROVIDER;
  delete process.env.MOCK;
  const net = mockFetch(() => { throw new Error('network should not be used'); });
  try {
    const owner = AI.resolve({ headers: {} });
    assert.equal(owner.provider, 'cursor-agent');
    assert.equal(owner.mock, false);
    const demo = AI.resolve({ headers: { 'x-golu-mock': '1', 'x-ai-provider': 'openai' } });
    assert.equal(demo.mock, true);
    assert.equal(await AI.notReady(demo), null);
    const models = await AI.models(demo);
    assert.equal(models.text, 'mock');
    const themes = await studio.getThemes(AI.client(demo), { id: 'unit-mock-game', name: 'Unit Game', theme_ideas: 'candy; pirates' }, { refresh: true });
    assert.ok(themes.themes.length >= 1);
    assert.equal(net.calls.length, 0);
  } finally {
    net.restore();
    if (prevProvider === undefined) delete process.env.AI_PROVIDER; else process.env.AI_PROVIDER = prevProvider;
    if (prevMock === undefined) delete process.env.MOCK; else process.env.MOCK = prevMock;
    fs.rmSync(path.join(studio.CACHE, 'mock', 'unit-mock-game'), { recursive: true, force: true });
  }
});

test('OpenAI text, JSON, code and image requests use the current API shape', async () => {
  openai.clearCache();
  const prev = { text: process.env.OPENAI_TEXT_MODEL, code: process.env.OPENAI_CODE_MODEL, image: process.env.OPENAI_IMAGE_MODEL };
  delete process.env.OPENAI_TEXT_MODEL;
  delete process.env.OPENAI_CODE_MODEL;
  delete process.env.OPENAI_IMAGE_MODEL;
  const net = mockFetch((call) => {
    if (call.url.endsWith('/models')) {
      return jsonResponse({ data: [{ id: 'gpt-6.2-sol' }, { id: 'gpt-6.2-astra' }, { id: 'gpt-image-2.6-flare' }, { id: 'whisper-1' }, { id: 'gpt-4o-mini' }] });
    }
    if (call.url.endsWith('/chat/completions')) return chatOk(call.body.response_format ? '{"ok":true}' : 'OK');
    if (call.url.endsWith('/images/generations')) return jsonResponse({ data: [{ b64_json: Buffer.from('png').toString('base64') }] });
    return jsonResponse({ error: { message: 'unexpected ' + call.url } }, 404);
  });
  try {
    const key = 'sk-test-openai';
    const ctx = AI.resolve({ headers: { 'x-ai-provider': 'openai', 'x-openai-key': key } });
    const client = AI.client(ctx);
    const text = await client.text({ prompt: 'Say hi', system: 'Be brief', maxTokens: 32, temperature: 0.2 });
    assert.equal(text, 'OK');
    const code = await client.text({ prompt: 'Write html', maxTokens: 100 }, 'code');
    assert.equal(code, 'OK');
    const json = await openai.generateText(key, 'gpt-6.2-sol', { prompt: 'Return JSON', json: true, maxTokens: 64 });
    assert.deepEqual(json, { ok: true });
    const image = await client.image({ prompt: 'a gem', aspect: '1:1', background: 'transparent' });
    assert.equal(image.mime, 'image/png');
    assert.ok(image.data);

    const chats = net.calls.filter((c) => c.url === 'https://api.openai.com/v1/chat/completions');
    assert.ok(chats.length >= 3);
    for (const c of chats) {
      assert.equal(c.method, 'POST');
      assert.equal(c.headers.authorization, `Bearer ${key}`);
      assert.equal(c.body.stream, true);
      assert.ok(c.body.max_completion_tokens);
      assert.ok(c.body.messages.length >= 1);
    }
    assert.equal(chats[0].body.model, 'gpt-6.2-sol');
    assert.equal(chats[0].body.messages[0].role, 'system');
    assert.equal(chats[1].body.model, 'gpt-6.2-astra');
    const jsonCall = chats.find((c) => c.body.response_format);
    assert.equal(jsonCall.body.response_format.type, 'json_object');
    assert.match(JSON.stringify(jsonCall.body.messages), /ONLY valid JSON/);

    const img = net.calls.find((c) => c.url.endsWith('/images/generations'));
    assert.equal(img.headers.authorization, `Bearer ${key}`);
    assert.equal(img.body.model, 'gpt-image-2.6-flare');
    assert.equal(img.body.prompt, 'a gem');
    assert.equal(img.body.n, 1);
    assert.equal(img.body.output_format, 'png');
    assert.equal(img.body.background, 'transparent');
    assert.equal(img.body.size, '1024x1024');

    const pingNet = mockFetch((call) => {
      if (call.url.endsWith('/models')) return jsonResponse({ data: [{ id: 'gpt-6.2-sol' }, { id: 'gpt-6.2-astra' }] });
      assert.equal(call.body.max_completion_tokens, 256);
      assert.equal(call.body.model, 'gpt-6.2-sol');
      assert.match(call.body.messages[0].content, /word OK/);
      return chatOk('OK');
    });
    try {
      const ping = await openai.ping('sk-test-ping');
      assert.equal(ping.ok, true);
      assert.equal(ping.model, 'gpt-6.2-sol');
    } finally { pingNet.restore(); }
  } finally {
    net.restore();
    openai.clearCache();
    for (const [k, v] of Object.entries({ OPENAI_TEXT_MODEL: prev.text, OPENAI_CODE_MODEL: prev.code, OPENAI_IMAGE_MODEL: prev.image })) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

test('OpenAI drops a rejected image and still returns text', async () => {
  openai.clearCache();
  let n = 0;
  const net = mockFetch((call) => {
    n += 1;
    if (n === 1) return jsonResponse({ error: { message: 'Image input is not supported' } }, 400);
    assert.equal(typeof call.body.messages[0].content, 'string');
    assert.doesNotMatch(call.body.messages[0].content, /image_url/);
    assert.match(call.body.messages[0].content, /written art direction/);
    return chatOk('drew it from the brief');
  });
  try {
    const out = await openai.generateText('sk-test-vision', 'gpt-6.2-sol', {
      prompt: 'Match this screenshot',
      images: [{ mime: 'image/png', data: 'aaaa' }],
      maxTokens: 32,
    });
    assert.equal(out, 'drew it from the brief');
    const first = net.calls[0].body.messages.at(-1).content;
    assert.equal(first[0].type, 'image_url');
    assert.match(first[0].image_url.url, /^data:image\/png;base64,aaaa$/);
  } finally { net.restore(); openai.clearCache(); }
});

test('xAI chat, JSON and image requests use api.x.ai', async () => {
  xai.clearCache();
  const prev = { text: process.env.XAI_TEXT_MODEL, code: process.env.XAI_CODE_MODEL, image: process.env.XAI_IMAGE_MODEL };
  delete process.env.XAI_TEXT_MODEL;
  delete process.env.XAI_CODE_MODEL;
  delete process.env.XAI_IMAGE_MODEL;
  const net = mockFetch((call) => {
    if (call.url.endsWith('/models')) {
      return jsonResponse({ data: [{ id: 'grok-4.7' }, { id: 'grok-4.5' }, { id: 'grok-imagine-image-2.0' }, { id: 'grok-imagine-video-1.5' }] });
    }
    if (call.url.endsWith('/chat/completions')) return chatOk(call.body.response_format ? '{"theme":"candy"}' : 'OK');
    if (call.url.endsWith('/images/generations')) return jsonResponse({ data: [{ b64_json: Buffer.from('img').toString('base64') }] });
    return jsonResponse({ error: { message: 'unexpected' } }, 404);
  });
  try {
    const key = 'xai-test-key';
    const ctx = AI.resolve({ headers: { 'x-ai-provider': 'xai', 'x-xai-key': key } });
    assert.equal(ctx.key, key);
    const client = AI.client(ctx);
    assert.equal(await client.text({ prompt: 'Hi', maxTokens: 16 }), 'OK');
    assert.equal(await client.text({ prompt: 'Code', maxTokens: 16 }, 'code'), 'OK');
    const json = await xai.generateText(key, 'grok-4.7', { prompt: 'Return JSON', json: true, maxTokens: 32 });
    assert.deepEqual(json, { theme: 'candy' });
    const image = await xai.generateImage(key, 'grok-imagine-image-2.0', { prompt: 'backdrop', aspect: '9:16' });
    assert.ok(image.data);

    const chats = net.calls.filter((c) => c.url === 'https://api.x.ai/v1/chat/completions');
    assert.equal(chats[0].headers.authorization, `Bearer ${key}`);
    assert.equal(chats[0].body.model, 'grok-4.7');
    assert.equal(chats[1].body.model, 'grok-4.7');
    const jsonCall = chats.find((c) => c.body.response_format);
    assert.equal(jsonCall.body.response_format.type, 'json_object');
    const img = net.calls.find((c) => c.url === 'https://api.x.ai/v1/images/generations');
    assert.deepEqual(img.body, { model: 'grok-imagine-image-2.0', prompt: 'backdrop', n: 1, response_format: 'b64_json', aspect_ratio: '9:16' });
  } finally {
    net.restore();
    xai.clearCache();
    for (const [k, v] of Object.entries({ XAI_TEXT_MODEL: prev.text, XAI_CODE_MODEL: prev.code, XAI_IMAGE_MODEL: prev.image })) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

test('a failed image call does not fail art; Cursor stays on SVG', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"></svg>';
  const concept = { title: 'Gem Sort', tagline: 'Sort gems', art_direction: 'glossy', palette: ['#fff', '#000', '#f00', '#0f0'], sprites: [{ key: 'gem', description: 'a red gem' }] };
  const text = async (opts) => opts.prompt.includes('game sprites') ? `=== gem ===\n${svg}` : `=== background ===\n${svg}\n=== icon ===\n${svg}`;
  let openaiImages = 0;
  const failed = await studio.makeAssets({
    ctx: { mock: false, provider: 'openai' },
    models: async () => ({ image: 'gpt-image-2.6-flare', text: 't', code: 'c' }),
    image: async () => { openaiImages += 1; throw new Error('image model not on this key'); },
    text,
  }, concept);
  assert.equal(openaiImages, 1);
  assert.ok(failed.background.includes('<svg'));
  assert.equal(failed.raster, undefined);
  assert.ok(failed.sprites.gem.includes('<svg'));

  let cursorImages = 0;
  const cursor = await studio.makeAssets({
    ctx: { mock: false, provider: 'cursor-agent' },
    models: async () => { throw new Error('should not list models for cursor art'); },
    image: async () => { cursorImages += 1; return { mime: 'image/png', data: 'xx' }; },
    text,
  }, concept);
  assert.equal(cursorImages, 0);
  assert.ok(cursor.background.includes('<svg'));

  xai.clearCache();
  const net = mockFetch((call) => {
    if (call.url.endsWith('/models')) return jsonResponse({ data: [{ id: 'grok-4.7' }, { id: 'grok-imagine-image-2.0' }] });
    return jsonResponse({ error: { message: 'image model missing' } }, 400);
  });
  try {
    const client = AI.client(AI.resolve({ headers: { 'x-ai-provider': 'xai', 'x-xai-key': 'xai-test-no-image' } }));
    assert.equal(await client.image({ prompt: 'icon' }), null);
  } finally { net.restore(); xai.clearCache(); }
});

test('Create HTML5 defaults to Cursor Grok 4.7 and can switch to Opus', async () => {
  const cursorAgent = require('../lib/cursor-agent');
  const prev = { AI_PROVIDER: process.env.AI_PROVIDER, H5_MODEL: process.env.H5_MODEL, H5_AI_PROVIDER: process.env.H5_AI_PROVIDER, MOCK: process.env.MOCK, XAI_API_KEY: process.env.XAI_API_KEY, CURSOR_AGENT_CODE_MODEL: process.env.CURSOR_AGENT_CODE_MODEL, CURSOR_AGENT_TEXT_MODEL: process.env.CURSOR_AGENT_TEXT_MODEL };
  delete process.env.AI_PROVIDER;
  delete process.env.H5_MODEL;
  delete process.env.MOCK;
  delete process.env.XAI_API_KEY;
  delete process.env.CURSOR_AGENT_CODE_MODEL;
  delete process.env.CURSOR_AGENT_TEXT_MODEL;
  process.env.H5_AI_PROVIDER = 'xai';
  try {
    const main = AI.resolve({ headers: {} });
    const h5 = AI.resolveH5({ headers: {} });
    assert.equal(main.provider, 'cursor-agent');
    assert.equal(h5.provider, 'cursor-agent');
    assert.equal(h5.key, 'subscription');
    assert.equal(h5.h5Model, 'grok-4.7');
    assert.equal(h5.overrides.code, 'grok-4.7');
    assert.equal(main.overrides.code, undefined);
    const opus = AI.resolveH5({ headers: { 'x-h5-model': 'opus' } });
    assert.equal(opus.provider, 'cursor-agent');
    assert.equal(opus.h5Model, 'opus');
    assert.equal(opus.overrides.code, 'opus');
    assert.equal(AI.resolve({ headers: { 'x-h5-model': 'opus' } }).overrides.code, undefined);

    const ids = ['claude-4.6-sonnet-medium', 'claude-opus-4-8', 'grok-4.7', 'grok-4.7-high', 'grok-imagine-image'];
    assert.equal(cursorAgent.pickGrok47(ids), 'grok-4.7');
    assert.equal(cursorAgent.pickGrok47(['composer-2', 'claude-opus-4-8']), null);
    assert.equal(cursorAgent.h5CodeModel(ids, 'grok-4.7', 'claude-opus-4-8', 'claude-4.6-sonnet-medium'), 'grok-4.7');
    assert.equal(cursorAgent.h5CodeModel(ids, 'opus', 'claude-opus-4-8', 'claude-4.6-sonnet-medium'), 'claude-opus-4-8');
    assert.equal(cursorAgent.h5CodeModel([], 'grok-4.7', null, null), 'grok-4.7');
    assert.equal(cursorAgent.h5CodeModel(ids, 'claude-opus-4-8', 'claude-opus-4-8', 'sonnet'), null);

    const plain = await cursorAgent.chooseModels('subscription', {});
    assert.equal(plain.text, 'sonnet-4.5');
    assert.equal(plain.code, 'opus-4.5');
    const grokBuild = await cursorAgent.chooseModels('subscription', { code: 'grok-4.7' });
    assert.equal(grokBuild.code, 'grok-4.7');
    assert.equal(grokBuild.text, 'sonnet-4.5');
    const opusBuild = await cursorAgent.chooseModels('subscription', { code: 'opus' });
    assert.equal(opusBuild.code, 'opus-4.5');
    const why = await AI.notReady(h5);
    assert.doesNotMatch(String(why || ''), /xAI|XAI_API_KEY/i);

    const teammate = AI.resolveH5({ headers: { 'x-ai-provider': 'openai', 'x-openai-key': 'sk-test', 'x-h5-model': 'opus' } });
    assert.equal(teammate.provider, 'openai');
    assert.equal(teammate.h5Model, null);
    assert.equal(teammate.overrides.code, undefined);

    const server = fs.readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(server, /app\.post\('\/api\/h5'[\s\S]*AI\.resolveH5\(req\)/);
    assert.match(server, /app\.get\('\/api\/games\/:id\/themes'[\s\S]*studio\.getThemes\(ctx\(req\)/);
    assert.match(server, /app\.post\('\/api\/ideas'[\s\S]*const ai = ctx\(req\)/);
    assert.match(server, /app\.post\('\/api\/rate'[\s\S]*const ai = ctx\(req\)/);
    const autopilot = fs.readFileSync(require('path').join(__dirname, '..', 'lib', 'autopilot.js'), 'utf8');
    assert.match(autopilot, /AI\.client\(AI\.resolve\(\{ headers: \{\} \}\)\)/);
    assert.doesNotMatch(autopilot, /resolveH5/);
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

test('provider choice is detected, and a bad sheet is a note rather than a raw error', async () => {
  assert.equal(setup.recommend({ installed: true, loggedIn: true }, { installed: true, loggedIn: true }), 'cursor-agent');
  assert.equal(setup.recommend({ installed: true, loggedIn: false }, { installed: true, loggedIn: true }), 'claude-code');
  assert.equal(setup.recommend({ installed: true, loggedIn: null }, { installed: true, loggedIn: null }), null);
  assert.equal(setup.recommend({ installed: false, loggedIn: false }, { installed: false, loggedIn: false }), null);
  assert.equal(AI.wantsRaster('openai', 'gpt-image-2.6-flare'), true);
  assert.equal(AI.wantsRaster('xai', 'grok-imagine-image-2.0'), true);
  assert.equal(AI.wantsRaster('cursor-agent', null), false);
  assert.equal(AI.wantsRaster('gemini', 'gemini-2.5-flash-image'), false);
  assert.equal(AI.wantsRaster('anthropic', null), false);

  const file = path.join(os.tmpdir(), `golu-install-${process.pid}.json`);
  const prev = process.env.GOLU_INSTALL_FILE;
  process.env.GOLU_INSTALL_FILE = file;
  try {
    fs.writeFileSync(file, JSON.stringify({ mode: 'teammate', setupComplete: false }));
    assert.equal(setup.needsPick(), true);
    setup.markComplete({ provider: 'xai' });
    assert.equal(setup.needsPick(), false);
    assert.equal(setup.readInstall().provider, 'xai');
  } finally {
    if (prev === undefined) delete process.env.GOLU_INSTALL_FILE; else process.env.GOLU_INSTALL_FILE = prev;
    fs.rmSync(file, { force: true });
  }
  assert.match(friendlyNote('Sheet is not publicly readable (HTTP 403). Share → Anyone with the link'), /publicly readable/);
  assert.match(friendlyNote('Sheet is not publicly readable (got an HTML page).'), /copy saved on this computer/);
  assert.match(friendlyNote('timed out fetching ratings sheet'), /Showing the copy saved/);
  assert.equal(friendlyNote(null), null);
});

test('API keys are written only to .env and other lines are kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'golu-env-'));
  const file = path.join(dir, '.env');
  fs.writeFileSync(file, '# keep me\nPORT=5173\nANTHROPIC_API_KEY=sk-ant-old\n');
  const prev = {
    AI_PROVIDER: process.env.AI_PROVIDER,
    XAI_API_KEY: process.env.XAI_API_KEY,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    MOCK: process.env.MOCK,
  };
  try {
    upsertEnv(dir, { AI_PROVIDER: 'xai', XAI_API_KEY: 'xai-test-local', ANTHROPIC_API_KEY: 'sk-ant-old' });
    const text = fs.readFileSync(file, 'utf8');
    assert.match(text, /# keep me/);
    assert.match(text, /PORT=5173/);
    assert.match(text, /XAI_API_KEY=xai-test-local/);
    assert.equal(process.env.XAI_API_KEY, 'xai-test-local');
    assert.equal(process.env.AI_PROVIDER, 'xai');
    const mode = fs.statSync(file).mode & 0o777;
    if (process.platform !== 'win32') assert.equal(mode, 0o600);
    upsertEnv(dir, { MOCK: '' });
    const cleared = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(cleared, /^MOCK=/m);
    assert.equal(process.env.MOCK, undefined);
    const env = {};
    const saved = process.env.PORT;
    delete process.env.PORT;
    delete process.env.AI_PROVIDER;
    delete process.env.XAI_API_KEY;
    loadEnv(dir);
    env.PORT = process.env.PORT;
    env.XAI_API_KEY = process.env.XAI_API_KEY;
    assert.equal(env.PORT, '5173');
    assert.equal(env.XAI_API_KEY, 'xai-test-local');
    if (saved === undefined) delete process.env.PORT; else process.env.PORT = saved;
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Pluggable AI provider.
//   cursor-agent (default): Cursor CLI on the user's Cursor subscription (no API key)
//   claude-code: Claude Code CLI on the user's Claude Pro/Max subscription (no API key)
//   anthropic: Anthropic Messages API (ANTHROPIC_API_KEY)
//   gemini:    Google Gemini API (GEMINI_API_KEY)
//   openai:    OpenAI API (OPENAI_API_KEY) — the teammate's own key
//   xai:       Grok via the xAI API (XAI_API_KEY) — OpenAI-compatible at https://api.x.ai/v1
//   MOCK=1 / demo mode: offline mock content
// Per-request overrides come from UI headers. Keys also live in .env on this computer only.
const anthropic = require('./anthropic');
const gemini = require('./gemini');
const claudeCode = require('./claude-code');
const cursorAgent = require('./cursor-agent');
const openai = require('./openai');
const xai = require('./xai');

const PROVIDERS = ['cursor-agent', 'claude-code', 'anthropic', 'gemini', 'openai', 'xai'];
const API_PROVIDERS = ['anthropic', 'gemini', 'openai', 'xai'];
const LABEL = {
  'cursor-agent': 'Cursor subscription (Cursor CLI)',
  'claude-code': 'Claude subscription (Claude Code)',
  anthropic: 'Anthropic API',
  gemini: 'Gemini API',
  openai: 'OpenAI API',
  xai: 'Grok (xAI) API',
};
const KEY_HEADER = {
  anthropic: 'x-anthropic-key',
  gemini: 'x-gemini-key',
  openai: 'x-openai-key',
  xai: 'x-xai-key',
};
const KEY_ENV = {
  anthropic: 'ANTHROPIC_API_KEY',
  gemini: 'GEMINI_API_KEY',
  openai: 'OPENAI_API_KEY',
  xai: 'XAI_API_KEY',
};
const SHORT = {
  anthropic: 'Anthropic',
  gemini: 'Gemini',
  openai: 'OpenAI',
  xai: 'Grok',
};

const LIB = {
  gemini, anthropic, openai, xai, 'cursor-agent': cursorAgent, 'claude-code': claudeCode,
};

function headerOf(req, name) {
  return (req.headers[name] || '').toString().trim();
}

function keyFor(provider, h) {
  const headerName = KEY_HEADER[provider];
  const envName = KEY_ENV[provider];
  const fromBrowser = headerName ? h(headerName) : '';
  const key = headerName ? (fromBrowser || (envName && process.env[envName]) || '') : 'subscription';
  const keySource = fromBrowser ? 'browser' : key && key !== 'subscription' ? 'server env/.env' : null;
  return { key, keySource };
}

function resolve(req) {
  const h = (n) => headerOf(req, n);
  const mock = process.env.MOCK === '1' || h('x-golu-mock') === '1';
  let provider = (h('x-ai-provider') || process.env.AI_PROVIDER || '').toLowerCase();
  if (!PROVIDERS.includes(provider)) provider = 'cursor-agent';
  const { key, keySource } = keyFor(provider, h);
  const overrides = { text: h('x-text-model') || undefined, code: h('x-code-model') || undefined, image: h('x-image-model') || undefined };
  return { mock, provider, key, overrides, keySource };
}

// Create HTML5 uses its own provider. Unset means Grok, so themes and mockups can stay on Cursor.
// Model overrides from Settings are for the main provider and are not forwarded here.
function resolveH5(req) {
  const h = (n) => headerOf(req, n);
  const mock = process.env.MOCK === '1' || h('x-golu-mock') === '1';
  let provider = (h('x-h5-ai-provider') || process.env.H5_AI_PROVIDER || 'xai').toLowerCase();
  if (!PROVIDERS.includes(provider)) provider = 'xai';
  const { key, keySource } = keyFor(provider, h);
  return { mock, provider, key, overrides: {}, keySource, h5: true };
}

const libFor = (p) => LIB[p] || claudeCode;
const isCli = (p) => p === 'cursor-agent' || p === 'claude-code';
// Raster art is optional. Cursor, Claude, Anthropic and Gemini keep the SVG path they already use.
function wantsRaster(provider, imageModel) {
  return (provider === 'openai' || provider === 'xai') && !!imageModel;
}

// Returns null when ready, else a user-facing reason.
async function notReady(ctx) {
  if (ctx.mock) return null;
  if (ctx.provider === 'cursor-agent') {
    const s = await cursorAgent.status();
    if (!s.installed) return 'Cursor CLI is not installed. Run `curl https://cursor.com/install -fsS | bash`, then `cursor-agent login` (see the setup card on the home screen).';
    if (s.loggedIn === false) return 'Cursor CLI is not signed in. Run `cursor-agent login` in Terminal and sign in with your Cursor account.';
    return null;
  }
  if (ctx.provider === 'claude-code') {
    const s = await claudeCode.status();
    if (!s.installed) return 'Claude Code CLI is not installed. Run `npm install -g @anthropic-ai/claude-code`, then `claude` once to sign in (see the setup card on the home screen).';
    if (s.loggedIn === false) return 'Claude Code is not signed in. Run `claude` in a terminal and sign in with your Claude app account.';
    return null;
  }
  if (!ctx.key && ctx.h5 && ctx.provider === 'xai') return 'No xAI key yet. Add XAI_API_KEY in Settings or .env, or switch Create HTML5 to Cursor.';
  if (!ctx.key) return `No ${SHORT[ctx.provider] || ctx.provider} API key. Add it on the Pick your AI screen or in Settings, or turn on Demo mode.`;
  return null;
}

async function models(ctx) {
  if (ctx.mock) return { text: 'mock', code: 'mock', image: null, textCandidates: [], imageCandidates: [], error: null };
  if (!isCli(ctx.provider) && !ctx.key) return { text: null, code: null, image: null, textCandidates: [], imageCandidates: [], error: `No ${SHORT[ctx.provider] || ctx.provider} API key set` };
  return libFor(ctx.provider).chooseModels(ctx.key, ctx.overrides);
}

function client(ctx) {
  const lib = libFor(ctx.provider);
  let chosen = null;
  const get = async () => (chosen ||= await models(ctx));
  return {
    ctx,
    models: get,
    notReady: () => notReady(ctx),
    async text(opts, which = 'text') {
      const why = await notReady(ctx);
      if (why) throw Object.assign(new Error(why), { status: 401 });
      const m = await get();
      return lib.generateText(ctx.key, which === 'code' ? m.code : m.text, opts);
    },
    // Null when this provider has no image model or the call fails. Callers fall back to SVG.
    async image(opts) {
      if (ctx.mock) return null;
      if (typeof lib.generateImage !== 'function') return null;
      const why = await notReady(ctx);
      if (why) return null;
      const m = await get();
      if (!m.image) return null;
      try { return await lib.generateImage(ctx.key, m.image, opts || {}); }
      catch (e) {
        console.warn(`[ai] image generation skipped (${ctx.provider}): ${e.message}`);
        return null;
      }
    },
  };
}

async function validateKey(provider, key) {
  if (!API_PROVIDERS.includes(provider)) throw Object.assign(new Error('Pick an API provider.'), { status: 400 });
  const trimmed = String(key || '').trim();
  if (!trimmed) throw Object.assign(new Error('Paste your API key.'), { status: 400 });
  const lib = libFor(provider);
  if (typeof lib.ping === 'function') return lib.ping(trimmed);
  const chosen = await lib.chooseModels(trimmed);
  if (chosen.error && /401|403|invalid api key|api key not valid|incorrect api key/i.test(chosen.error)) {
    throw Object.assign(new Error(chosen.error), { status: 401 });
  }
  const reply = await lib.generateText(trimmed, chosen.text, {
    prompt: 'Reply with exactly the word OK and nothing else.',
    maxTokens: 32,
    temperature: 0,
    timeoutMs: 45000,
  });
  const text = String(reply || '').trim();
  return { ok: text.length > 0, reply: text.slice(0, 80), model: chosen.text };
}

function browserKeySent(req) {
  return Object.values(KEY_HEADER).some((name) => String(req.headers[name] || '').trim());
}

module.exports = {
  resolve, resolveH5, models, client, notReady, validateKey, browserKeySent, wantsRaster,
  PROVIDERS, API_PROVIDERS, LABEL, KEY_ENV, KEY_HEADER, SHORT, isCli,
};

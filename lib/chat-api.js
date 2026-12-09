// Shared OpenAI-compatible chat + image client (OpenAI and xAI).
// The API key is sent only as a Bearer token and is never logged.
const { extractJson } = require('./gemini');

class AIError extends Error { constructor(msg, status) { super(msg); this.status = status; } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const keyHash = (k) => require('crypto').createHash('sha256').update(String(k)).digest('hex').slice(0, 12);
const modelCache = new Map();

function scrub(msg, key) {
  const s = String(msg || '');
  return key ? s.split(key).join('***') : s;
}

function messageText(j) {
  const msg = j?.choices?.[0]?.message;
  const c = msg?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((p) => (typeof p === 'string' ? p : (p?.text || ''))).join('');
  return '';
}

async function readSse(res) {
  let buf = '', out = '';
  const dec = new TextDecoder();
  for await (const chunk of res.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      let ev;
      try { ev = JSON.parse(payload); } catch { continue; }
      if (ev.error) throw new AIError(ev.error.message || 'Stream error', 502);
      const d = ev.choices?.[0]?.delta;
      if (!d) continue;
      if (typeof d.content === 'string') out += d.content;
      else if (Array.isArray(d.content)) out += d.content.map((p) => p?.text || '').join('');
    }
  }
  return out;
}

async function call(base, key, pathPart, { method = 'POST', body, timeoutMs = 300000, retries = 2 } = {}) {
  if (!key) throw new AIError('No API key.', 401);
  const url = `${base.replace(/\/$/, '')}/${String(pathPart).replace(/^\//, '')}`;
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctl.signal,
      });
      const ctype = res.headers.get('content-type') || '';
      if (!res.ok) {
        const text = await res.text();
        let j = null;
        try { j = JSON.parse(text); } catch { /* plain text */ }
        const msg = j?.error?.message || text.slice(0, 300) || res.statusText;
        const err = new AIError(scrub(`${res.status}: ${msg}`, key), res.status);
        if ([429, 500, 502, 503, 504].includes(res.status) && attempt < retries) {
          lastErr = err;
          await sleep(1500 * (attempt + 1) ** 2);
          continue;
        }
        throw err;
      }
      if (ctype.includes('text/event-stream') || (body?.stream && !ctype.includes('json'))) return readSse(res);
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { json = null; }
      if (body?.stream && json) return messageText(json);
      return json;
    } catch (e) {
      if (e.name === 'AbortError') e = new AIError(`Request timed out after ${Math.round(timeoutMs / 1000)}s`, 504);
      if (e instanceof AIError && ![429, 500, 502, 503, 504].includes(e.status)) throw e;
      lastErr = e;
      if (attempt < retries) await sleep(1500 * (attempt + 1) ** 2);
    } finally { clearTimeout(t); }
  }
  throw lastErr;
}

async function listModels(base, key) {
  const h = `${base}:${keyHash(key)}`;
  const c = modelCache.get(h);
  if (c && Date.now() - c.at < 10 * 60 * 1000) return c.models;
  const j = await call(base, key, 'models', { method: 'GET', timeoutMs: 20000, retries: 1 });
  const models = j?.data || [];
  modelCache.set(h, { at: Date.now(), models });
  return models;
}

function userContent(prompt, images) {
  if (!images?.length) return prompt;
  return [
    ...images.map((im) => ({ type: 'image_url', image_url: { url: `data:${im.mime || 'image/png'};base64,${im.data}` } })),
    { type: 'text', text: prompt },
  ];
}

function buildBody({ model, prompt, system, images, temperature, maxTokens, json, stream }) {
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  const text = prompt + (json ? '\n\nRespond with ONLY valid JSON, no prose, no code fences.' : '');
  messages.push({ role: 'user', content: userContent(text, images) });
  const body = { model, messages, temperature, max_completion_tokens: maxTokens, stream: !!stream };
  if (json) body.response_format = { type: 'json_object' };
  return body;
}

function relax(body, message) {
  const m = String(message || '');
  let changed = false;
  if (body.temperature != null && /temperature/i.test(m)) { delete body.temperature; changed = true; }
  if (body.max_completion_tokens != null && /max_completion_tokens/i.test(m)) {
    body.max_tokens = body.max_completion_tokens;
    delete body.max_completion_tokens;
    changed = true;
  }
  if (body.response_format && /response_format|json_object|structured/i.test(m)) { delete body.response_format; changed = true; }
  const hasImage = JSON.stringify(body.messages || []).includes('image_url');
  if (hasImage && /image|vision|multimodal/i.test(m)) {
    body.messages = (body.messages || []).map((msg) => {
      if (!Array.isArray(msg.content)) return msg;
      const text = msg.content.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
      return { role: msg.role, content: `${text}\n\n(A reference image could not be attached. Follow the written art direction.)` };
    });
    changed = true;
  }
  return changed;
}

async function generateText(base, key, model, { prompt, system, images = [], temperature = 0.9, maxTokens = 8192, timeoutMs = 900000, json = false } = {}) {
  if (!key) throw new AIError('No API key. Add it on the Pick your AI screen or in .env.', 401);
  const body = buildBody({ model, prompt, system, images, temperature, maxTokens, json, stream: true });
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const out = await call(base, key, 'chat/completions', { body, timeoutMs, retries: 0 });
      const text = typeof out === 'string' ? out : messageText(out);
      if (!text) throw new AIError('Model returned no text', 502);
      return json ? extractJson(text) : text;
    } catch (e) {
      lastErr = e;
      if (e.status === 400 && relax(body, e.message)) continue;
      if ([429, 500, 502, 503, 504].includes(e.status) && attempt < 3) { await sleep(1500 * (attempt + 1) ** 2); continue; }
      throw e;
    }
  }
  throw lastErr;
}

function imageResult(j) {
  const item = j?.data?.[0];
  if (!item) return null;
  const b64 = item.b64_json || item.b64;
  if (b64) return { mime: item.mime || 'image/png', data: b64, url: null };
  if (item.url) return { mime: 'image/png', data: null, url: item.url };
  return null;
}

async function downloadUrl(url) {
  const res = await fetch(url);
  if (!res.ok) throw new AIError(`Image download failed (${res.status})`, res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  const mime = (res.headers.get('content-type') || 'image/png').split(';')[0];
  return { mime, data: buf.toString('base64') };
}

async function generateImage(base, key, model, body, { timeoutMs = 180000 } = {}) {
  if (!key) throw new AIError('No API key.', 401);
  let j;
  try {
    j = await call(base, key, 'images/generations', { body, timeoutMs, retries: 1 });
  } catch (e) {
    if (e.status !== 400) throw e;
    j = await call(base, key, 'images/generations', { body: { model, prompt: body.prompt, n: 1 }, timeoutMs, retries: 0 });
  }
  const img = imageResult(j);
  if (!img) throw new AIError('Image model returned no image', 502);
  if (img.data) return { mime: img.mime, data: img.data };
  return downloadUrl(img.url);
}

function clearCache() { modelCache.clear(); }

module.exports = {
  AIError, listModels, generateText, generateImage, buildBody, relax, messageText, clearCache, scrub,
};

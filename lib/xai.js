// xAI Grok API. OpenAI-compatible at https://api.x.ai/v1.
// Text and code default to grok-4.7 (xAI's current flagship, including code).
// Images use POST /v1/images/generations with grok-imagine-image-2.0.
// xAI accepts image *input* only as a public https URL, so a data-URI screenshot
// is dropped and the written art direction is used instead (see chat-api relax()).
const chat = require('./chat-api');

const BASE = () => (process.env.XAI_BASE_URL || 'https://api.x.ai/v1').replace(/\/$/, '');
const DEFAULT_TEXT = 'grok-4.7';
const DEFAULT_IMAGE = 'grok-imagine-image-2.0';

function versionScore(id) {
  const m = String(id).match(/grok-(\d+)(?:\.(\d+))?/);
  return m ? Number(m[1]) * 100 + Number(m[2] || 0) : 0;
}
function isTextModel(id) {
  if (!/^grok-/i.test(id)) return false;
  return !/imagine|image|video|voice|tts/i.test(id);
}
function isImageModel(id) {
  return /imagine-image|^grok-image|image-generation/i.test(id) && !/video/i.test(id);
}

async function chooseModels(key, overrides = {}) {
  let textIds = [], imageIds = [], error = null;
  try {
    const models = await chat.listModels(BASE(), key);
    const ids = models.map((m) => m.id).filter(Boolean);
    textIds = ids.filter(isTextModel).sort((a, b) => versionScore(b) - versionScore(a) || b.localeCompare(a));
    imageIds = ids.filter(isImageModel).sort((a, b) => versionScore(b) - versionScore(a) || b.localeCompare(a));
  } catch (e) { error = e.message; }
  const text = overrides.text || process.env.XAI_TEXT_MODEL || (textIds.includes(DEFAULT_TEXT) ? DEFAULT_TEXT : (textIds[0] || DEFAULT_TEXT));
  const code = overrides.code || process.env.XAI_CODE_MODEL || text;
  const image = overrides.image || process.env.XAI_IMAGE_MODEL || (imageIds.includes(DEFAULT_IMAGE) ? DEFAULT_IMAGE : (imageIds.find((id) => /imagine-image/.test(id)) || imageIds[0] || DEFAULT_IMAGE));
  return { text, code, image, textCandidates: textIds.slice(0, 20), imageCandidates: imageIds.slice(0, 10), error };
}

async function generateText(key, model, opts) {
  return chat.generateText(BASE(), key, model, opts);
}

function imageBody(model, { prompt, aspect = '1:1' }) {
  const aspect_ratio = aspect === '9:16' || aspect === '9:19.5' ? '9:16' : aspect === '16:9' ? '16:9' : '1:1';
  return { model, prompt, n: 1, response_format: 'b64_json', aspect_ratio };
}

async function generateImage(key, model, opts) {
  return chat.generateImage(BASE(), key, model, imageBody(model, opts));
}

async function ping(key) {
  const chosen = await chooseModels(key);
  if (chosen.error && /401|403|invalid api key|incorrect api key/i.test(chosen.error)) {
    throw Object.assign(new chat.AIError(chosen.error, 401), { status: 401 });
  }
  const reply = await generateText(key, chosen.text, {
    prompt: 'Reply with exactly the word OK and nothing else.',
    maxTokens: 256,
    temperature: 0,
    timeoutMs: 45000,
  });
  const text = String(reply || '').trim();
  return { ok: text.length > 0, reply: text.slice(0, 80), model: chosen.text };
}

module.exports = {
  AIError: chat.AIError, chooseModels, generateText, generateImage, ping, imageBody,
  DEFAULT_TEXT, DEFAULT_IMAGE, clearCache: chat.clearCache,
};

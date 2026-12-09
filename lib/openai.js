// OpenAI API (https://api.openai.com/v1). Chat completions for text, JSON and H5 code.
// Images use POST /v1/images/generations. Defaults follow the current model guide:
// gpt-6.2-sol for everyday text, gpt-6.2-astra for code, gpt-image-2.6-flare for images.
// A models-list lookup overrides these when the key can see newer ids.
const chat = require('./chat-api');

const BASE = () => (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
const DEFAULT_TEXT = 'gpt-6.2-sol';
const DEFAULT_CODE = 'gpt-6.2-astra';
const DEFAULT_IMAGE = 'gpt-image-2.6-flare';

function versionScore(id) {
  const m = String(id).match(/(\d+)(?:\.(\d+))?/);
  return m ? Number(m[1]) * 100 + Number(m[2] || 0) : 0;
}
function isTextModel(id) {
  if (!/^gpt-/i.test(id)) return false;
  return !/image|realtime|audio|transcribe|embed|tts|whisper|moderation|search|davinci|babbage|instruct|vision-preview/i.test(id);
}
function isImageModel(id) {
  return /^gpt-image|^chatgpt-image/i.test(id);
}

async function chooseModels(key, overrides = {}) {
  let textIds = [], imageIds = [], error = null;
  try {
    const models = await chat.listModels(BASE(), key);
    const ids = models.map((m) => m.id).filter(Boolean);
    textIds = ids.filter(isTextModel).sort((a, b) => versionScore(b) - versionScore(a) || b.localeCompare(a));
    imageIds = ids.filter(isImageModel).sort((a, b) => versionScore(b) - versionScore(a) || a.localeCompare(b));
  } catch (e) { error = e.message; }
  const text = overrides.text || process.env.OPENAI_TEXT_MODEL || (textIds.includes(DEFAULT_TEXT) ? DEFAULT_TEXT : (textIds[0] || DEFAULT_TEXT));
  const code = overrides.code || process.env.OPENAI_CODE_MODEL || (textIds.includes(DEFAULT_CODE) ? DEFAULT_CODE : text);
  const image = overrides.image || process.env.OPENAI_IMAGE_MODEL || (imageIds.includes(DEFAULT_IMAGE) ? DEFAULT_IMAGE : (imageIds[0] || DEFAULT_IMAGE));
  return { text, code, image, textCandidates: textIds.slice(0, 20), imageCandidates: imageIds.slice(0, 10), error };
}

async function generateText(key, model, opts) {
  return chat.generateText(BASE(), key, model, opts);
}

function imageBody(model, { prompt, aspect = '1:1', background = 'opaque' }) {
  const size = aspect === '9:16' || aspect === '9:19.5' ? '1024x1536' : aspect === '16:9' ? '1536x1024' : '1024x1024';
  return {
    model,
    prompt,
    n: 1,
    size,
    quality: 'low',
    output_format: 'png',
    background: background === 'transparent' ? 'transparent' : 'opaque',
  };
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
  DEFAULT_TEXT, DEFAULT_CODE, DEFAULT_IMAGE, clearCache: chat.clearCache,
};

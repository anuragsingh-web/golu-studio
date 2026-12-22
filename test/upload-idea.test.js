const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const studio = require('../lib/studio');

function startServer(port, extraEnv) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', NO_OPEN: '1', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const ready = new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start')), 15000);
    child.stdout.on('data', (buf) => {
      if (String(buf).includes('Golu Studio running')) { clearTimeout(t); resolve(); }
    });
    child.on('exit', (code) => { clearTimeout(t); reject(new Error('server exited ' + code)); });
  });
  return { child, ready };
}

async function waitJob(port, id) {
  for (let i = 0; i < 40; i++) {
    const j = await fetch(`http://127.0.0.1:${port}/api/jobs/${id}`).then((r) => r.json());
    if (j.status !== 'running') return j;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('job timed out');
}

test('idea files fill the upload text, including json', () => {
  assert.deepEqual(studio.ideaTextFromUpload({ title: '', idea: '', fileText: 'Merge fruit in a night market.', fileName: 'idea.md' }), { title: '', idea: 'Merge fruit in a night market.' });
  const parsed = studio.ideaTextFromUpload({ title: '', idea: '', fileText: '{"title":"Night Market","idea":"Sort lanterns, then merge them."}', fileName: 'idea.json' });
  assert.equal(parsed.title, 'Night Market');
  assert.equal(parsed.idea, 'Sort lanterns, then merge them.');
});

test('upload-idea endpoint defaults to Cursor Grok 4.7, switches to Opus, and demo mode builds a game', async () => {
  const live = startServer(5199, { MOCK: '', AI_PROVIDER: '', H5_MODEL: '' });
  try {
    await live.ready;
    const grok = await fetch('http://127.0.0.1:5199/api/upload-idea', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Lanterns', idea: 'Sort glowing lanterns and merge matching stacks.' }),
    });
    const grokBody = await grok.json();
    assert.equal(grok.status, 401);
    assert.equal(grokBody.provider, 'cursor-agent');
    assert.equal(grokBody.h5Model, 'grok-4.7');
    assert.doesNotMatch(grokBody.error || '', /XAI_API_KEY|xAI key/i);

    const opus = await fetch('http://127.0.0.1:5199/api/upload-idea', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-h5-model': 'opus' },
      body: JSON.stringify({ title: 'Lanterns', idea: 'Sort glowing lanterns and merge matching stacks.' }),
    });
    const opusBody = await opus.json();
    assert.equal(opus.status, 401);
    assert.equal(opusBody.provider, 'cursor-agent');
    assert.equal(opusBody.h5Model, 'opus');
  } finally {
    live.child.kill('SIGTERM');
  }

  const demo = startServer(5198, { MOCK: '1', AI_PROVIDER: '' });
  try {
    await demo.ready;
    const started = await fetch('http://127.0.0.1:5198/api/upload-idea', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-golu-mock': '1', 'x-h5-model': 'grok-4.7' },
      body: JSON.stringify({ title: 'Demo Lanterns', idea: 'Tap stacks of lanterns and merge a full stack.' }),
    });
    const body = await started.json();
    assert.equal(started.status, 200);
    assert.ok(body.jobId);
    assert.equal(body.provider, 'cursor-agent');
    assert.equal(body.h5Model, 'grok-4.7');
    const job = await waitJob(5198, body.jobId);
    assert.equal(job.status, 'done', job.error || 'demo upload failed');
    assert.ok(job.result?.url);
    assert.equal(job.result.provider, 'mock');
    const page = await fetch(`http://127.0.0.1:5198${job.result.url}`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<html/i);
  } finally {
    demo.child.kill('SIGTERM');
  }
});

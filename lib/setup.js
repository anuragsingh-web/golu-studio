// First-run provider detection for a teammate install.
// The installer writes data/install.json { mode: "teammate", setupComplete: false }.
// The owner's checkout has no such file, so the home screen stays as it is.
const fs = require('fs');
const path = require('path');
const { ROOT } = require('./data');
const browser = require('./browser');

function installFile() {
  return process.env.GOLU_INSTALL_FILE || path.join(ROOT, 'data', 'install.json');
}

function readInstall() {
  try { return JSON.parse(fs.readFileSync(installFile(), 'utf8')); } catch { return null; }
}

function writeInstall(obj) {
  const file = installFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2));
}

function needsPick(inst = readInstall()) {
  return !!(inst && inst.mode === 'teammate' && !inst.setupComplete);
}

// Cursor signed in wins. Claude Code is next. Anything not confirmed signed-in is left for the person to choose.
function recommend(cursor, claude) {
  if (cursor && cursor.installed && cursor.loggedIn === true) return 'cursor-agent';
  if (claude && claude.installed && claude.loggedIn === true) return 'claude-code';
  return null;
}

async function detect({ fresh = false } = {}) {
  const cursorAgent = require('./cursor-agent');
  const claudeCode = require('./claude-code');
  const [cursor, claude] = await Promise.all([
    cursorAgent.status({ fresh }).catch((e) => ({ installed: false, loggedIn: false, error: e.message })),
    claudeCode.status({ fresh }).catch((e) => ({ installed: false, loggedIn: false, error: e.message })),
  ]);
  const inst = readInstall();
  const chromePath = browser.chromePath();
  return {
    needsPick: needsPick(inst),
    teammate: !!(inst && inst.mode === 'teammate'),
    setupComplete: !!(inst && inst.setupComplete),
    recommended: recommend(cursor, claude),
    cursorAgent: publicStatus(cursor),
    claudeCode: publicStatus(claude),
    chrome: chromePath ? 'found' : 'missing',
    chromePath: chromePath || null,
    savedProvider: process.env.AI_PROVIDER || null,
    mock: process.env.MOCK === '1',
  };
}

function publicStatus(s) {
  if (!s) return { installed: false, loggedIn: false };
  return {
    installed: !!s.installed,
    loggedIn: s.loggedIn === true ? true : s.loggedIn === false ? false : null,
    path: s.path || null,
    version: s.version || null,
    account: s.account || null,
    note: s.note || null,
    error: s.error || null,
  };
}

function markComplete({ provider } = {}) {
  const inst = readInstall() || { mode: 'local', installedAt: new Date().toISOString() };
  inst.setupComplete = true;
  inst.completedAt = new Date().toISOString();
  if (provider) inst.provider = provider;
  writeInstall(inst);
  return inst;
}

module.exports = { installFile, readInstall, writeInstall, needsPick, recommend, detect, markComplete, publicStatus };

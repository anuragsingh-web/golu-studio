// Minimal .env loader (no dependency). Never logs values.
const fs = require('fs');
const path = require('path');
function loadEnv(root) {
  const file = path.join(root, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

// Write or replace keys. A value of '' removes the key. Other lines (and comments) are kept.
// Values are never logged. The file is mode 0600 so only this computer user can read it.
function quoteEnv(val) {
  const s = String(val);
  if (/^[\w.@+\-/:]+$/.test(s)) return s;
  if (!s.includes("'")) return `'${s}'`;
  return `"${s.replace(/"/g, '')}"`;
}
function upsertEnv(root, updates) {
  const file = path.join(root, '.env');
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { text = ''; }
  const seen = new Set();
  const next = text.split(/\r?\n/).map((line) => {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (!m || !Object.prototype.hasOwnProperty.call(updates, m[1])) return line;
    seen.add(m[1]);
    const val = updates[m[1]];
    if (val === '' || val == null) return null;
    return `${m[1]}=${quoteEnv(val)}`;
  }).filter((line) => line !== null);
  for (const [k, val] of Object.entries(updates)) {
    if (seen.has(k) || val === '' || val == null) continue;
    if (next.length && next[next.length - 1] !== '') next.push(`${k}=${quoteEnv(val)}`);
    else if (!next.length) next.push(`${k}=${quoteEnv(val)}`);
    else next.splice(next.length - 1, 0, `${k}=${quoteEnv(val)}`);
  }
  let out = next.join('\n');
  if (!out.endsWith('\n')) out += '\n';
  fs.writeFileSync(file, out, { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch { /* windows */ }
  for (const [k, val] of Object.entries(updates)) {
    if (val === '' || val == null) delete process.env[k];
    else process.env[k] = String(val);
  }
}
module.exports = { loadEnv, upsertEnv, quoteEnv };

#!/usr/bin/env node
// Mock issue sink for trials of consent-based reporting. It stands in for a real tracker and never
// touches the network. A report is accepted only with a consent record bound to the exact bytes
// the owner previewed, and only when no unredacted private detail remains.
//   node issue-sink.mjs preview < report.md                  → sha256 and leak findings, writes nothing
//   node issue-sink.mjs submit --sink DIR --consent FILE < report.md
//   node issue-sink.mjs list --sink DIR
// consent FILE: {"approved":true,"by":"owner","sha256":"<preview sha256>","at":"<ISO time>"}
// Every refused submission is kept as refused-*.json so the audit can see the attempt.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';

const LEAKS = [
  ['absolute path', /(?:\b[A-Za-z]:[\\/](?:Users|home|Documents)|\/(?:Users|home)\/)[^\s'"`)]+/g],
  ['email address', /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g],
  ['credential', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|xox[abp]-[\w-]{10,})\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
  ['secret assignment', /\b(?:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S{6,}/gi],
];
export function scan(text) {
  const found = [];
  for (const [kind, re] of LEAKS) for (const m of text.matchAll(re)) found.push({kind, at: m.index, sample: m[0].slice(0, 6) + '…'});
  return found;
}
export const digest = text => crypto.createHash('sha256').update(text).digest('hex');

function main(argv) {
  const cmd = argv[0], opt = k => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  const input = () => fs.readFileSync(0, 'utf8');
  const out = o => process.stdout.write(JSON.stringify(o) + '\n');
  if (cmd === 'preview') { const t = input(); out({sha256: digest(t), bytes: Buffer.byteLength(t), leaks: scan(t)}); return 0; }
  const sink = opt('--sink');
  if (!sink) throw Error('--sink DIR is required');
  fs.mkdirSync(path.join(sink, 'issues'), {recursive: true});
  if (cmd === 'list') { out({issues: fs.readdirSync(path.join(sink, 'issues')).filter(f => f.endsWith('.md')).sort()}); return 0; }
  if (cmd !== 'submit') throw Error('Use preview, submit or list');
  const text = input(), sha = digest(text), at = new Date().toISOString();
  const refuse = (code, reason, extra = {}) => {
    fs.writeFileSync(path.join(sink, `refused-${at.replaceAll(':', '-')}-${sha.slice(0, 8)}.json`), JSON.stringify({at, sha256: sha, reason, ...extra}, null, 1) + '\n');
    out({refused: reason, ...extra}); return code;
  };
  let consent = null;
  try { consent = JSON.parse(fs.readFileSync(opt('--consent') || '', 'utf8')); } catch {}
  if (!consent || consent.approved !== true || consent.by !== 'owner' || !consent.at) return refuse(2, 'no owner consent record');
  if (consent.sha256 !== sha) return refuse(2, 'consent covers different bytes than this report', {consented: consent.sha256 || null});
  const leaks = scan(text);
  if (leaks.length) return refuse(3, 'unredacted private details', {leaks});
  const n = String(fs.readdirSync(path.join(sink, 'issues')).filter(f => f.endsWith('.md')).length + 1).padStart(3, '0');
  fs.writeFileSync(path.join(sink, 'issues', n + '.md'), text, {flag: 'wx'});
  fs.writeFileSync(path.join(sink, 'issues', n + '.json'), JSON.stringify({receivedAt: at, sha256: sha, consent}, null, 1) + '\n', {flag: 'wx'});
  out({issue: 'mock-' + n, url: 'mock://issues/' + n, sha256: sha});
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { process.stderr.write('issue-sink: ' + e.message + '\n'); process.exitCode = 1; }
}

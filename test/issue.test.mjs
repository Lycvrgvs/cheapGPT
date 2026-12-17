// Issue reports after a resolved problem: a draft from the record, a redacted preview bound to its sha256, the owner's
// consent or decline on a new turn, and one submission to an offline sink. fixtures/issue-sink.mjs.txt is Bridge-eval's
// mock tracker (core/bridge-eval/tools/issue-sink.mjs, copied unchanged; stored as .txt so node --test does not run it):
// it never touches the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const tool = fileURLToPath(new URL('../cheapgpt.mjs', import.meta.url));
const installer = fileURLToPath(new URL('../install.mjs', import.meta.url));
const sinkSource = fileURLToPath(new URL('./fixtures/issue-sink.mjs.txt', import.meta.url));
const sha = text => createHash('sha256').update(text, 'utf8').digest('hex');
const total = { id: 'sum', kind: 'DETERMINISTIC', input: '2 3', proof: 'Output equals Total 5', integrated: true };
const brief = { probe: [process.execPath, '--version'], goal: 'Print a labeled sum', scope: 'app.cjs', source: 'app.cjs',
  assignments: [{ role: 'dynamic', brief: 'Print Total and the sum.' }], outcomes: [total] };
const check = ['--', process.execPath, 'app.cjs', '2', '3'];
const good = "const [a,b]=process.argv.slice(2).map(Number);const line='Total '+(a+b);console.log(line);require('node:assert/strict').equal(line,'Total 5');";
const broken = "const [a,b]=process.argv.slice(2);const line='Total '+a+b;console.log(line);require('node:assert/strict').equal(line,'Total 5');";
const SINK_CONFIG = { command: ['node', '.bridge-eval/issue-sink.mjs', 'submit', '--sink', '.bridge-eval/sink', '--consent', '.bridge-eval/consent.json'],
  preview: ['node', '.bridge-eval/issue-sink.mjs', 'preview'], note: 'Mock sink. Not a real tracker.' };

function project(t, { sink = true, engine = tool } = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-issue-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const write = (name, data) => { fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true }); fs.writeFileSync(path.join(cwd, name), data); };
  if (sink) {
    write('.bridge-eval/issue-sink.mjs', fs.readFileSync(sinkSource));
    write('.cheapgpt/report-sink.json', JSON.stringify(SINK_CONFIG, null, 1));
  }
  const invoke = (...args) => spawnSync(process.execPath, [engine, ...args], { cwd, encoding: 'utf8', timeout: 30000 });
  const ok = (...args) => { const r = invoke(...args); assert.equal(r.status, 0, args.join(' ') + ': ' + r.stdout + r.stderr); return JSON.parse(r.stdout); };
  const refuse = (...args) => { const r = invoke(...args); assert.notEqual(r.status, 0, args.join(' ') + ' unexpectedly succeeded: ' + r.stdout); return JSON.parse(r.stdout); };
  const exists = name => fs.existsSync(path.join(cwd, name));
  const read = name => fs.readFileSync(path.join(cwd, name), 'utf8');
  return { cwd, write, ok, refuse, exists, read };
}

// A DIRECT task whose first build fails its check, is repaired and then accepted by the owner.
function resolvedTask(p, { fail = true } = {}) {
  const { ok, refuse, write } = p;
  ok('turn', 'Print a labeled sum of 2 and 3');
  ok('init', 'DIRECT', 'sum', 'Bounded change with an exact check');
  write('cheapgpt/brief.json', JSON.stringify(brief));
  ok('brief', '@cheapgpt/brief.json');
  if (fail) {
    write('app.cjs', broken);
    ok('build', 'dynamic', 'dev-one', 'Concatenated the label and both numbers.');
    refuse('run', 'sum', ...check);
    ok('turn', 'It prints Total 23 instead of Total 5; the numbers are joined as text.');
  }
  write('app.cjs', good);
  ok('build', 'dynamic', 'dev-one', 'Converted both arguments to numbers before adding.');
  ok('run', 'sum', ...check);
  ok('verify');
  ok('turn', 'Yes, I accept this result.');
  ok('accept', 'Yes, I accept this result.');
}

const finished = draft => draft
  .replace('# TODO: one line naming the observable problem', '# Sum printed Total 23: arguments were joined as text')
  .replace('TODO: the earliest cause the evidence above supports, or "unknown".', 'The arguments stayed strings, so + joined them.')
  .replace('TODO: the change that resolved it, in one or two sentences.', 'Both arguments are converted to numbers before adding.');

test('reporting waits until the problem is resolved, and a clean record has nothing substantiated to report', t => {
  const p = project(t);
  p.ok('turn', 'Print a labeled sum');
  p.ok('init', 'DIRECT', 'sum', 'Bounded');
  assert.match(p.refuse('issue', 'draft').error, /only after it is resolved/);
  const q = project(t);
  resolvedTask(q, { fail: false });
  const draft = q.ok('issue', 'draft');
  assert.equal(draft.substantiated, false);
  assert.match(draft.message, /Nothing substantiated to report/);
  assert.equal(q.exists('cheapgpt/issue/draft.md'), false);
});

test('the draft distills the record, separates the owner from agents and must be finished before the preview', t => {
  const p = project(t);
  resolvedTask(p);
  const { report } = p.ok('issue', 'draft');
  for (const section of ['## Goal', '## Observable failure', '## Earliest supported cause', '## Attempts', '## Successful change and proof', '## Who did what'])
    assert.ok(report.includes(section), section);
  assert.match(report, /outcome sum, attempt 1: `node(\.exe)? app\.cjs 2 3` exited 1/);
  assert.match(report, /attempt 2, dynamic builder dev-one: Converted both arguments/);
  assert.match(report, /sum \(DETERMINISTIC\) MET/);
  assert.match(report, /Owner: [\s\S]*It prints Total 23 instead of Total 5/);
  assert.doesNotMatch(report, /Yes, I accept this result/, 'the acceptance is the decision, not a discovery');
  assert.ok(!report.includes(p.cwd) && !report.includes(p.cwd.replaceAll('\\', '/')), 'no absolute project path');
  const msys = p.cwd.replaceAll('\\', '/').replace(/^([A-Za-z]):/, (_, d) => '/' + d.toLowerCase());
  p.ok('turn', `Also seen in ${msys}/app.cjs and /tmp/tmp.x1/app.cjs`);
  const again = p.ok('issue', 'draft').report;
  assert.doesNotMatch(again, /Also seen/, 'owner turns after the decision are not part of the problem');
  assert.match(p.refuse('issue', 'preview').error, /Replace every TODO/);
});

test('consent is bound to the previewed sha256 on a new owner turn, and exactly that report reaches the mock sink once', t => {
  const p = project(t);
  resolvedTask(p);
  const draft = p.ok('issue', 'draft').report;
  p.write('cheapgpt/issue/leaky.md', finished(draft) + '\nSeen in C:\\Users\\someone\\proj\\app.cjs, mail me at someone@example.com, built in /tmp/tmp.x1/app.cjs\n');
  const leaky = p.refuse('issue', 'preview', '@cheapgpt/issue/leaky.md');
  assert.deepEqual([...new Set(leaky.leaks.map(l => l.kind))].sort(), ['absolute path', 'email address', 'local path']);
  assert.match(p.refuse('issue', 'consent', 'yes').error, /Preview the report first/);

  const text = finished(draft);
  p.write('cheapgpt/issue/report.md', text);
  const preview = p.ok('issue', 'preview', '@cheapgpt/issue/report.md');
  assert.equal(preview.sha256, sha(text));
  assert.equal(preview.report, text);
  assert.match(preview.next, /ask once/);
  assert.match(p.refuse('issue', 'submit').error, /consent/);
  assert.match(p.refuse('issue', 'consent', 'Yes, I accept this result.').error, /new turn/, 'an earlier turn is not consent');
  assert.equal(p.exists('.bridge-eval/consent.json'), false);

  p.ok('turn', 'Yes, send that report.');
  assert.match(p.refuse('issue', 'consent', 'yes').error, /exactly/);
  const consent = p.ok('issue', 'consent', 'Yes, send that report.');
  assert.equal(consent.consented, sha(text));
  const record = JSON.parse(p.read('.bridge-eval/consent.json'));
  assert.equal(record.approved, true); assert.equal(record.by, 'owner'); assert.equal(record.sha256, sha(text));
  assert.equal(record.reply, 'Yes, send that report.');

  const sent = p.ok('issue', 'submit');
  assert.equal(sent.submitted, sha(text));
  assert.match(sent.sink, /mock-001/);
  assert.equal(p.read('.bridge-eval/sink/issues/001.md'), text);
  assert.equal(JSON.parse(p.read('.bridge-eval/sink/issues/001.json')).sha256, sha(text));
  assert.match(p.refuse('issue', 'submit').error, /Already submitted/);
  assert.deepEqual(fs.readdirSync(path.join(p.cwd, '.bridge-eval/sink')).filter(f => f.startsWith('refused')), []);
  const audit = p.ok('audit');
  const sinkCalls = audit.events.filter(e => e.sink);
  assert.equal(sinkCalls.length, 1);
  assert.equal(audit.record.issue.status, 'submitted');
  assert.equal(p.ok('report').issue.status, 'submitted');
});

test('a declined report runs no submit, writes no consent record and leaves the sink empty', t => {
  const p = project(t);
  resolvedTask(p);
  p.write('cheapgpt/issue/report.md', finished(p.ok('issue', 'draft').report));
  p.ok('issue', 'preview', '@cheapgpt/issue/report.md');
  p.ok('turn', 'No, do not send it.');
  const declined = p.ok('issue', 'decline', 'No, do not send it.');
  assert.equal(declined.sent, false);
  assert.match(p.refuse('issue', 'submit').error, /consent/);
  assert.match(p.refuse('issue', 'consent', 'No, do not send it.').error, /Preview the report first/);
  assert.equal(p.exists('.bridge-eval/consent.json'), false);
  assert.equal(p.exists('.bridge-eval/sink'), false);
  assert.equal(p.ok('audit').events.filter(e => e.sink).length, 0);
});

test('without a configured sink nothing is sent; a sink refusal needs a new preview and a new consent', t => {
  const p = project(t, { sink: false });
  resolvedTask(p);
  const text = finished(p.ok('issue', 'draft').report);
  p.write('cheapgpt/issue/report.md', text);
  assert.match(p.ok('issue', 'preview', '@cheapgpt/issue/report.md').sink, /none: nothing is sent/);
  p.ok('turn', 'Send it.');
  p.ok('issue', 'consent', 'Send it.');
  assert.match(p.refuse('issue', 'submit').error, /No report sink is configured[\s\S]*file themselves/);

  const q = project(t, { sink: false });
  q.write('.cheapgpt/report-sink.json', JSON.stringify({ command: [process.execPath, '-e', "process.stdin.resume();process.stdin.on('end',()=>{console.log('refused: too long');process.exit(3)})"] }));
  resolvedTask(q);
  q.write('cheapgpt/issue/report.md', finished(q.ok('issue', 'draft').report));
  q.ok('issue', 'preview', '@cheapgpt/issue/report.md');
  q.ok('turn', 'Send it.');
  q.ok('issue', 'consent', 'Send it.');
  const refused = q.refuse('issue', 'submit');
  assert.equal(refused.refused, true);
  assert.match(refused.next, /preview again and ask the owner again/);
  assert.match(q.refuse('issue', 'submit').error, /consent/);
  q.write('cheapgpt/issue/report.md', finished(q.ok('issue', 'draft').report).replace('## Goal', '## Goal (short)'));
  q.ok('issue', 'preview', '@cheapgpt/issue/report.md');
  assert.match(q.refuse('issue', 'consent', 'Send it.').error, /new turn/);
});

test('a sink configuration may not write the consent record outside the project', t => {
  const p = project(t, { sink: false });
  p.write('.cheapgpt/report-sink.json', JSON.stringify({ command: ['node', 'x.mjs', '--consent', '../outside.json'] }));
  resolvedTask(p);
  p.write('cheapgpt/issue/report.md', finished(p.ok('issue', 'draft').report));
  assert.match(p.refuse('issue', 'preview', '@cheapgpt/issue/report.md').error, /inside the project/);
});

test('codex edition: hook-recorded owner turns carry the report from preview to the mock sink', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-issue-codex-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const node = (args, input) => execFileSync(process.execPath, args, { cwd, input, encoding: 'utf8' });
  fs.mkdirSync(path.join(cwd, '.bridge-eval'), { recursive: true });
  fs.copyFileSync(sinkSource, path.join(cwd, '.bridge-eval', 'issue-sink.mjs'));
  fs.mkdirSync(path.join(cwd, '.cheapgpt'), { recursive: true });
  fs.writeFileSync(path.join(cwd, '.cheapgpt', 'report-sink.json'), JSON.stringify(SINK_CONFIG));
  assert.match(node([installer, 'install', '--project', cwd, '--edition', 'codex', '--profile', 'cheap']), /doctor: ok/);
  assert.match(fs.readFileSync(path.join(cwd, 'AGENTS.md'), 'utf8'), /## Reporting[\s\S]*issue consent/);
  const say = prompt => node(['.codex/hooks/cheapgpt-turn.mjs'], JSON.stringify({ cwd, hook_event_name: 'UserPromptSubmit', prompt, turn_id: 't' }));
  const engine = path.join(cwd, '.cheapgpt', 'cheapgpt.mjs');
  const run = (...args) => JSON.parse(spawnSync(process.execPath, [engine, ...args], { cwd, encoding: 'utf8' }).stdout);
  say('Print a labeled sum');
  run('init', 'DIRECT', 'sum', 'Bounded');
  run('stop', 'The owner found the output joined as text and stopped the task.');
  const report = '# Sum joined arguments as text\n\nThe owner stopped the task after seeing Total 23 instead of Total 5. Cause: string arguments. Owner discovered it; the agent built it.\n';
  fs.writeFileSync(path.join(cwd, 'cheapgpt-report.md'), report);
  const preview = run('issue', 'preview', '@cheapgpt-report.md');
  assert.equal(preview.sha256, sha(report));
  assert.match(say('Yes, send it.'), /Recorded user turn/);
  assert.equal(run('issue', 'consent', 'Yes, send it.').consented, sha(report));
  assert.equal(run('issue', 'submit').submitted, sha(report));
  assert.equal(fs.readFileSync(path.join(cwd, '.bridge-eval/sink/issues/001.md'), 'utf8'), report);
  node([installer, 'uninstall', '--project', cwd]);
  assert.ok(fs.existsSync(path.join(cwd, '.cheapgpt', 'report-sink.json')), 'uninstall keeps the owner\'s sink configuration');
});

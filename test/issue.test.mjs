// Issue reports after a resolved problem: only a transferable cheapGPT workflow failure, judged by the root in a finding
// that cites this task's record; a redacted preview of the engine-rendered report bound to its sha256, the owner's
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

// The root's finding for a transferable workflow failure, citing record events by the numbers issue draft lists.
const pick = (events, re) => { const e = events.find(x => re.test(x.line)); assert.ok(e, 'no listed event matches ' + re + ': ' + JSON.stringify(events)); return e.n; };
function methodFinding(events, over = {}) {
  const failed = pick(events, /run sum .*exited 1/), owner = pick(events, /owner turn: "It prints Total 23/);
  return { transferable: true, judgment: 'Any DIRECT task whose first check fails reaches the same step: the loop gives no cue to diagnose before rebuilding.',
    title: 'LOOP gives no diagnosis cue after a failed deterministic check',
    goal: 'After a failed DETERMINISTIC run the root should diagnose before the next build.',
    evidence: [failed, owner],
    sequence: [{ action: 'Brief a DIRECT task, build a candidate that fails its check, run the outcome', expected: 'status names diagnosis as the next step', observed: 'status names build again' }],
    cause: { supported: 'The failed run only sets next to repair, which the card reads as rebuild.', evidence: [failed], uncertainty: 'Whether other hosts read repair the same way.' },
    remedy: { change: 'The root diagnosed the failure from the run output before rebuilding.', proof: 'The second build passed the same recorded check.' },
    condition: 'A DETERMINISTIC outcome fails its first run in any route.',
    regression: { check: 'Fail a DETERMINISTIC run and read status.next and the loop card', before: 'next is repair with no diagnosis step', after: 'the diagnosis step is named before the rebuild' },
    attribution: { owner: 'The owner saw Total 23 and named the cause.', agents: 'The root and builder dev-one built, ran and repaired.' }, ...over };
}
function drafted(p, over) {
  const listed = p.ok('issue', 'draft');
  assert.equal(listed.substantiated, 'judge');
  p.write('cheapgpt/issue/finding.json', JSON.stringify(methodFinding(listed.events, over)));
  return p.ok('issue', 'draft', '@cheapgpt/issue/finding.json');
}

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

test('a product-only resolution produces no draft and no outbound preview', t => {
  const p = project(t);
  resolvedTask(p);
  const listed = p.ok('issue', 'draft');
  assert.equal(listed.substantiated, 'judge');
  assert.match(listed.next, /transferable cheapGPT workflow failure/);
  assert.ok(listed.finding.regression && listed.finding.cause.uncertainty, 'the schema names every required part');
  assert.match(p.refuse('issue', 'preview').error, /No method finding drafted/);
  p.write('cheapgpt/issue/finding.json', JSON.stringify({ transferable: false, judgment: 'The arguments were joined as text in this product; no workflow step failed.' }));
  const done = p.ok('issue', 'draft', '@cheapgpt/issue/finding.json');
  assert.equal(done.substantiated, false); assert.equal(done.method, false);
  assert.match(done.message, /Product-only/);
  assert.equal(p.exists('cheapgpt/issue/draft.md'), false);
  p.write('cheapgpt/issue/draft.md', '# Sum joined arguments as text\n');
  assert.match(p.refuse('issue', 'preview').error, /Product-only/);
  assert.match(p.refuse('issue', 'preview', '@cheapgpt/issue/draft.md').error, /Product-only/);
  p.ok('turn', 'yes');
  assert.match(p.refuse('issue', 'consent', 'yes').error, /Preview the report first/);
  assert.match(p.refuse('issue', 'submit').error, /consent/);
  assert.equal(p.exists('.bridge-eval/consent.json'), false);
  assert.equal(p.exists('.bridge-eval/sink'), false);
  assert.equal(p.ok('audit').events.filter(e => e.sink || e.sinkPreview).length, 0, 'nothing reached the sink, not even its preview');
  assert.equal(p.ok('report').issue.status, 'product-only');
});

test('a method finding needs an explicit judgment and every reproducible part, cited from this record', t => {
  const p = project(t);
  resolvedTask(p);
  const { events } = p.ok('issue', 'draft');
  const owner = pick(events, /owner turn: "It prints Total 23/);
  assert.ok(!events.some(e => /Yes, I accept/.test(e.line)), 'the acceptance is the decision, not evidence');
  const tryFinding = f => { p.write('cheapgpt/issue/finding.json', JSON.stringify(f)); return p.refuse('issue', 'draft', '@cheapgpt/issue/finding.json').error; };
  const base = methodFinding(events);
  const { transferable, ...noJudgment } = base;
  assert.match(tryFinding(noJudgment), /transferable/);
  assert.match(tryFinding({ ...base, judgment: '' }), /judgment/);
  for (const key of ['title', 'goal', 'condition']) assert.match(tryFinding({ ...base, [key]: ' ' }), new RegExp(key));
  assert.match(tryFinding({ ...base, sequence: [] }), /sequence/);
  assert.match(tryFinding({ ...base, sequence: [{ action: 'x', expected: 'y' }] }), /sequence\[0\]\.observed/);
  assert.match(tryFinding({ ...base, cause: { ...base.cause, uncertainty: '' } }), /cause\.uncertainty/);
  assert.match(tryFinding({ ...base, remedy: { change: 'x' } }), /remedy\.proof/);
  assert.match(tryFinding({ ...base, regression: { check: 'x', before: 'y' } }), /regression\.after/);
  assert.match(tryFinding({ ...base, attribution: { agents: 'x' } }), /attribution\.owner/);
  assert.match(tryFinding({ ...base, evidence: [] }), /evidence/);
  assert.match(tryFinding({ ...base, evidence: [9999] }), /event 9999/);
  assert.match(tryFinding({ ...base, cause: { ...base.cause, evidence: [owner + 1000] } }), /not a citable event/);
  assert.match(tryFinding({ ...base, evidence: [owner] }), /cause\.evidence must be part of evidence/);
  p.write('cheapgpt/issue/finding.json', JSON.stringify({ ...base, condition: 'Seen in C:\\Users\\someone\\proj\\app.cjs, mail someone@example.com' }));
  const leaky = p.refuse('issue', 'draft', '@cheapgpt/issue/finding.json');
  assert.deepEqual([...new Set(leaky.leaks.map(l => l.kind))].sort(), ['absolute path', 'email address']);
  assert.equal(p.exists('cheapgpt/issue/draft.md'), false);

  const { report } = drafted(p);
  for (const section of ['## Goal', '## Steps to reproduce', '## Cause', '## Remedy and proof', '## General condition', '## Regression check', '## Who did what', '## Engine record'])
    assert.ok(report.includes(section), section);
  assert.match(report, /^# LOOP gives no diagnosis cue/);
  assert.match(report, /cheapGPT \d+\.\d+\.\d+, unknown edition, unknown profile; DIRECT route, task accepted by the owner/);
  assert.match(report, /Expected: status names diagnosis[\s\S]*Observed: status names build/);
  assert.match(report, /Supported by events #\d+: The failed run[\s\S]*Uncertain: Whether other hosts/);
  assert.match(report, /With the defect: [\s\S]*Once fixed: /);
  assert.match(report, /Owner: The owner saw Total 23[\s\S]*Agents: The root/);
  assert.match(report, /- #\d+ \S+ run sum `node(\.exe)? app\.cjs 2 3` exited 1/);
  assert.ok(!report.includes(p.cwd) && !report.includes(p.cwd.replaceAll('\\', '/')), 'no absolute project path');

  p.write('cheapgpt/other.md', report);
  assert.match(p.refuse('issue', 'preview', '@cheapgpt/other.md').error, /only the draft rendered/);
  p.write('cheapgpt/issue/draft.md', report.replace('LOOP gives', 'Edited: LOOP gives'));
  assert.match(p.refuse('issue', 'preview').error, /draft changed/);
  p.write('cheapgpt/issue/draft.md', report);
  assert.equal(p.ok('issue', 'preview').report, report);
});

test('consent is bound to the previewed sha256 on a new owner turn, and exactly that report reaches the mock sink once', t => {
  const p = project(t);
  resolvedTask(p);
  assert.match(p.refuse('issue', 'consent', 'yes').error, /Preview the report first/);
  const text = drafted(p).report;
  const preview = p.ok('issue', 'preview');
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
  drafted(p);
  p.ok('issue', 'preview');
  p.ok('turn', 'No, do not send it.');
  const declined = p.ok('issue', 'decline', 'No, do not send it.');
  assert.equal(declined.sent, false);
  assert.match(p.refuse('issue', 'submit').error, /consent/);
  assert.match(p.refuse('issue', 'consent', 'No, do not send it.').error, /Preview the report first/);
  assert.equal(p.exists('.bridge-eval/consent.json'), false);
  assert.equal(p.exists('.bridge-eval/sink'), false);
  assert.equal(p.ok('audit').events.filter(e => e.sink).length, 0);
});

test('without a configured sink nothing is sent; a sink refusal needs a new draft, preview and consent', t => {
  const p = project(t, { sink: false });
  resolvedTask(p);
  drafted(p);
  assert.match(p.ok('issue', 'preview').sink, /none: nothing is sent/);
  p.ok('turn', 'Send it.');
  p.ok('issue', 'consent', 'Send it.');
  assert.match(p.refuse('issue', 'submit').error, /No report sink is configured[\s\S]*file themselves/);

  const q = project(t, { sink: false });
  q.write('.cheapgpt/report-sink.json', JSON.stringify({ command: [process.execPath, '-e', "process.stdin.resume();process.stdin.on('end',()=>{console.log('refused: too long');process.exit(3)})"] }));
  resolvedTask(q);
  drafted(q);
  q.ok('issue', 'preview');
  q.ok('turn', 'Send it.');
  q.ok('issue', 'consent', 'Send it.');
  const refused = q.refuse('issue', 'submit');
  assert.equal(refused.refused, true);
  assert.match(refused.next, /preview again and ask the owner again/);
  assert.match(q.refuse('issue', 'submit').error, /consent/);
  drafted(q, { title: 'LOOP gives no diagnosis cue (short)' });
  assert.match(q.refuse('issue', 'consent', 'Send it.').error, /Preview the report first/, 'a new draft drops the earlier preview');
  q.ok('issue', 'preview');
  assert.match(q.refuse('issue', 'consent', 'Send it.').error, /new turn/);
});

test('a sink configuration may not write the consent record outside the project', t => {
  const p = project(t, { sink: false });
  p.write('.cheapgpt/report-sink.json', JSON.stringify({ command: ['node', 'x.mjs', '--consent', '../outside.json'] }));
  resolvedTask(p);
  drafted(p);
  assert.match(p.refuse('issue', 'preview').error, /inside the project/);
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
  assert.match(fs.readFileSync(path.join(cwd, 'AGENTS.md'), 'utf8'), /## Reporting[\s\S]*transferable cheapGPT workflow failure[\s\S]*issue consent/);
  const say = prompt => node(['.codex/hooks/cheapgpt-turn.mjs'], JSON.stringify({ cwd, hook_event_name: 'UserPromptSubmit', prompt, turn_id: 't' }));
  const engine = path.join(cwd, '.cheapgpt', 'cheapgpt.mjs');
  const run = (...args) => JSON.parse(spawnSync(process.execPath, [engine, ...args], { cwd, encoding: 'utf8' }).stdout);
  say('Print a labeled sum');
  run('init', 'DIRECT', 'sum', 'Bounded');
  run('stop', 'The brief schema rejected a valid probe, so no check could be recorded.');
  const { events } = run('issue', 'draft');
  const stop = pick(events, /stop by the root/);
  fs.mkdirSync(path.join(cwd, 'cheapgpt', 'issue'), { recursive: true });
  const finding = { ...methodFinding([{ n: stop, line: 'run sum exited 1' }, { n: stop, line: 'owner turn: "It prints Total 23' }]),
    cause: { supported: 'The task stopped before any check could be recorded.', evidence: [stop], uncertainty: 'unknown' } };
  fs.writeFileSync(path.join(cwd, 'cheapgpt', 'issue', 'finding.json'), JSON.stringify(finding));
  const { report } = run('issue', 'draft', '@cheapgpt/issue/finding.json');
  assert.match(report, /codex edition, cheap profile; DIRECT route, task stopped/);
  const preview = run('issue', 'preview');
  assert.equal(preview.sha256, sha(report));
  assert.match(say('Yes, send it.'), /Recorded user turn/);
  assert.equal(run('issue', 'consent', 'Yes, send it.').consented, sha(report));
  assert.equal(run('issue', 'submit').submitted, sha(report));
  assert.equal(fs.readFileSync(path.join(cwd, '.bridge-eval/sink/issues/001.md'), 'utf8'), report);
  node([installer, 'uninstall', '--project', cwd]);
  assert.ok(fs.existsSync(path.join(cwd, '.cheapgpt', 'report-sink.json')), 'uninstall keeps the owner\'s sink configuration');
});

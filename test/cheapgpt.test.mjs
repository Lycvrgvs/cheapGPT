import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const tool = fileURLToPath(new URL('../cheapgpt.mjs', import.meta.url));
const dynamic = { role: 'dynamic', brief: 'Render the total and check the two-number example.' };
const mechanical = { role: 'mechanical', brief: 'Set label.txt to Total and check its exact spelling.' };
const total = { id: 'sum', kind: 'DETERMINISTIC', input: '2 3', proof: 'Output equals Total 5', integrated: true };
const label = { id: 'label', kind: 'HYBRID', input: '2 3', proof: 'Check prefix and read label for clarity.' };
const clarity = { id: 'clarity', kind: 'JUDGMENT', input: '2 3', proof: 'Read the combined line for ambiguity.' };
const brief = {
  probe: [process.execPath, '--version'], goal: 'Print a labeled sum', scope: 'app.cjs and label.txt', source: 'app.cjs',
  assignments: [dynamic], outcomes: [total],
};
const plan = {
  ...brief, planner: 'planner-one', approach: 'Read the label from label.txt.',
  assignments: [dynamic, mechanical], suggestions: ['Use a template'], outcomes: [total, label, clarity].map(x=>({...x,settled:['Keep the exact Total prefix']})),
};
const check = ['--', process.execPath, 'app.cjs', '2', '3'];
const app = "const [a,b] = process.argv.slice(2).map(Number);\n" +
  "const line = require('node:fs').readFileSync('label.txt','utf8') + ' ' + (a+b);\n" +
  "console.log(line); require('node:assert/strict').equal(line, 'Total 5');";
const verdict = (id, status = 'MET', reason = 'Total clearly identifies the number 5') => ({ id, status, reason });

function fixture(t, route = 'DIRECT') {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-flow-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const write = (name, data) => fs.writeFileSync(path.join(cwd, name), data);
  function invoke(...args) {
    const r = spawnSync(process.execPath, [tool, ...args.map(x => typeof x === 'string' ? x : JSON.stringify(x))],
      { cwd, encoding: 'utf8', timeout: 15000 });
    assert.ifError(r.error);
    assert.equal(r.signal, null);
    return r;
  }
  function ok(...args) {
    const r = invoke(...args);
    assert.equal(r.status, 0, args[0] + ': ' + r.stdout + r.stderr);
    return JSON.parse(r.stdout);
  }
  function refuse(...args) {
    const r = invoke(...args);
    assert.notEqual(r.status, 0, args[0] + ' unexpectedly succeeded: ' + r.stdout);
    assert.ok(JSON.parse(r.stdout));
  }
  const status = () => ok('status');
  const state = expected => assert.equal(status().state, expected);
  function build(code = app) {
    write('app.cjs', code);
    ok('build', 'dynamic', 'dev-one', 'Rendered sum. Checked example 2 3.');
  }
  write('app.cjs', "console.log('unfinished')");
  write('label.txt', route === 'DIRECT' ? 'Total' : 'Old');
  ok('turn', brief.goal);
  ok('init', route, 'sum-example', 'Exercise labeled output');
  state(route === 'DIRECT' ? 'BRIEF' : 'PLAN');
  assert.equal(status().route, route);
  return { ok, refuse, status, state, build, write };
}

test('DIRECT verifies an existing project without planning or review and requires a fresh exact acceptance', t => {
  const { ok, refuse, state, build, status, write } = fixture(t);
  refuse('verify');
  refuse('brief', { ...brief, assignments: [mechanical] });
  refuse('brief', { ...brief, outcomes: [label] });
  refuse('brief', { ...brief, outcomes: [total, total] });
  refuse('brief', { ...brief, outcomes: [{ ...total, proof: '' }] });
  write('cheapgpt/brief.json', JSON.stringify(brief));
  ok('brief', '@cheapgpt/brief.json');
  state('LOOP');
  refuse('build', 'dynamic', 'root', 'Self assessment');
  refuse('run', 'sum', ...check);
  build();
  refuse('verify');
  ok('run', 'sum', ...check);
  assert.equal(status().outcomes[0].status, 'MET');
  refuse('review-request');
  ok('verify');
  state('ACCEPT');
  refuse('accept', brief.goal);
  ok('turn', 'Yes, I accept this result.');
  refuse('accept', 'Yes');
  ok('accept', 'Yes, I accept this result.');
  state('DONE');
  refuse('correct', 'Late change');
});

test('PLAN integrates both roles and reuses settled judgments while requesting missing evidence', t => {
  const { ok, refuse, state, build, write } = fixture(t, 'PLAN');
  refuse('plan', { ...plan, planner: '' });
  refuse('plan', { ...plan, approach: '' });
  refuse('plan', {...plan,outcomes:[total]});
  const {planner,...source}=plan;
  write('cheapgpt/source.json', JSON.stringify(source));
  ok('plan','@cheapgpt/source.json',planner);
  for(const role of ['dynamic','mechanical']) assert.deepEqual(ok('packet',role).outcomes,source.outcomes);
  refuse('build', 'dynamic', plan.planner, 'Planner implementation');
  build();
  write('label.txt', 'Total');
  ok('build', 'mechanical', 'dev-two', 'Replaced Old with Total, checked exact spelling.');
  for (const id of ['sum', 'label', 'clarity']) ok('run', id, ...check);
  refuse('verify');
  const request = ok('review-request');
  assert.deepEqual(request.items.map(x => x.id).sort(), ['clarity', 'label']);
  assert.equal(request.goal, plan.goal);
  assert.equal(request.scope, plan.scope);
  assert.ok(request.revision && request.token);
  for (const item of request.items) {
    assert.deepEqual(item.settled,plan.outcomes[0].settled);
    assert.equal(item.stdout.trim(), 'Total 5');
    assert.equal(item.exit, 0);
    assert.equal(Object.hasOwn(item, 'verdict'), false);
  }
  const answers = [verdict('label'), verdict('clarity', 'UNVERIFIED', 'Need the full line')];
  for (const actor of ['root', plan.planner, 'dev-one', 'dev-two']) refuse('review', actor, request.token, answers);
  refuse('review', 'reader-one', request.token, [answers[0]]);
  refuse('review', 'reader-one', request.token, [...answers, verdict('sum')]);
  ok('review', 'reader-one', request.token, answers);
  refuse('verify');
  ok('run', 'clarity', ...check);
  const retry = ok('review-request');
  assert.deepEqual(retry.items.map(x => x.id), ['clarity']);
  refuse('review', 'reader-two', request.token, [verdict('clarity')]);
  ok('review', 'reader-two', retry.token, [verdict('clarity')]);
  ok('verify');
  state('ACCEPT');
  ok('correct', 'Fix label capitalization');
  state('LOOP');
});

test('failed assertions, repair, candidate drift and audit survive separate CLI calls', t => {
  const { ok, refuse, status, state, build, write } = fixture(t);
  ok('brief', brief);
  build(app.replace('a+b', 'a-b'));
  refuse('run', 'sum', ...check);
  assert.equal(status().outcomes[0].status, 'NOT_MET');
  refuse('verify');
  ok('note', 'Keep the original addition requirement');
  ok('usage', 'dynamic', { model: 'fixture-model', cost: 0.25, tokens: 42 });
  build();
  ok('run', 'sum', ...check);
  ok('verify');
  write('label.txt', 'Wrong');
  ok('turn', 'yes');
  refuse('accept', 'yes');
  const { events } = ok('audit');
  assert.ok(Array.isArray(events));
  const runs = events.filter(e => e.command === 'run').map(e => e.run);
  assert.deepEqual(runs.map(r => r.status), ['NOT_MET', 'MET']);
  assert.notEqual(runs[0].revision, runs[1].revision);
  assert.match(runs[0].stdout, /Total -1/);
  assert.equal(runs[1].stdout.trim(), 'Total 5');
  assert.ok(events.some(e => e.command === 'accept' && e.refusal));
  const history = JSON.stringify(events);
  for (const value of ['Keep the original addition requirement', 'fixture-model', 'dev-one', 'NOT_MET'])
    assert.ok(history.includes(value), value);
  ok('stop', 'Pause to discuss the changed label');
  state('STOPPED');
});

test('a changed candidate invalidates review and a broken assumption returns to planning', t => {
  const { ok, refuse, state, build, write } = fixture(t);
  ok('brief', { ...brief, outcomes: [{ ...clarity, integrated: true }] });
  build();
  refuse('run', 'clarity', '--', process.execPath, '-e', 'process.exit(0)');
  refuse('review-request');
  ok('run', 'clarity', ...check);
  const { token } = ok('review-request');
  write('label.txt', 'Unknown');
  refuse('review', 'reader', token, [verdict('clarity')]);
  refuse('verify');
  ok('replan', 'Label changes independently. Observed Unknown instead of Total.');
  state('PLAN');
  ok('plan', plan);
  state('LOOP');
});

test('discover the contract, reject unavailable proof and retain diagnostics without granting credit', t => {
  const { ok, refuse, build, status } = fixture(t);
  assert.ok(ok('--help').brief);
  refuse('brief', {...brief, probe: undefined});
  refuse('brief', {...brief, probe: [process.execPath,'-e','process.exit(2)']});
  refuse('brief', {...brief, probe: [process.execPath,'-e','0']});
  assert.match(ok('--help').brief.probe, /prints what it observed/);
  const refusals = ok('audit').events.filter(e => e.refusal && e.probe).map(e => e.refusal);
  assert.match(refusals[0], /the probe exited 2/);
  assert.match(refusals[1], /exited 0 but printed nothing[\s\S]*must print what it observed/, 'a silent success says what output is needed');
  assert.equal(status().state,'BRIEF');
  ok('brief',{...brief,outcomes:[{...label,integrated:true}]});
  build();
  const packet=ok('review-request','--diagnostic');
  refuse('review','reader',packet.token,[verdict('label')]);
  ok('review','reader',packet.token,[verdict('label','NOT_MET','Ambiguous label')]);
  refuse('verify');
  assert.equal(ok('report').next,'repair');
  build();
  ok('run','label',...check);
  const fresh=ok('review-request');
  assert.equal(ok('report').pending.token,fresh.token);
  ok('review','reader2',fresh.token,[verdict('label')]);
  ok('verify');
  assert.equal(ok('report').state,'ACCEPT');
  assert.match(ok('report').line,/DIRECT.*awaiting acceptance/);
  assert.deepEqual(ok('report').usageUnknown,['root','dynamic','reviewer']);
  assert.ok(ok('audit').events.some(e=>e.probe?.exit===2));
});

test('init takes an external task file or its bounded markdown section as the request and keeps the owner turn as receipt', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-request-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const run = (...args) => spawnSync(process.execPath, [tool, ...args], { cwd, encoding: 'utf8', timeout: 15000 });
  const ok = (...args) => { const r = run(...args); assert.equal(r.status, 0, r.stdout + r.stderr); return JSON.parse(r.stdout); };
  const refuse = (...args) => assert.notEqual(run(...args).status, 0, args.join(' '));
  fs.writeFileSync(path.join(cwd, 'START.md'), '# Trial\r\nSetup text.\r\n\r\n## Task\r\nBuild the replay tool.\r\n### Detail\r\nReport rejections.\r\n\r\n## Evidence\r\nNot part of the task.\r\n');
  ok('turn', 'done');
  refuse('init', 'DIRECT', 'replay', 'reason', '--request', 'START.md#Missing');
  refuse('init', 'DIRECT', 'replay', 'reason', '--request', '../START.md');
  refuse('init', 'DIRECT', 'replay', '--request', 'START.md#Task');
  ok('init', 'DIRECT', 'replay', 'Bounded CLI', '--request', 'START.md#Task');
  const s = ok('audit').record;
  assert.equal(s.request, 'Build the replay tool.\n### Detail\nReport rejections.');
  assert.equal(s.reason, 'Bounded CLI');
  assert.deepEqual({ file: s.requestSource.file, section: s.requestSource.section }, { file: 'START.md', section: 'Task' });
  assert.match(s.requestSource.sha256, /^[a-f0-9]{64}$/);
  assert.deepEqual({ turn: s.receipt.turn, prompt: s.receipt.prompt }, { turn: 1, prompt: 'done' });
  assert.equal(ok('status').request, s.request);
  ok('stop', 'test over');
  ok('turn', 'Build it from the whole file');
  ok('init', 'PLAN', 'whole', '--request', 'START.md', 'Whole file');
  const w = ok('audit').record;
  assert.match(w.request, /Not part of the task/);
  assert.equal(w.requestSource.section, null);
  assert.equal(w.receipt.prompt, 'Build it from the whole file');
  ok('stop', 'test over');
  ok('turn', 'Print hello');
  ok('init', 'DIRECT', 'hello', 'Plain');
  const p = ok('audit').record;
  assert.equal(p.request, 'Print hello');
  assert.equal(p.requestSource, null);
});

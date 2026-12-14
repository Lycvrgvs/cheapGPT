// The engine's data in the repository: flow.json and cards/ agree with each other and with the README diagram.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const node = (args, cwd = ROOT) => spawnSync(process.execPath, args, { cwd, encoding: 'utf8' });

function temporaryProject(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-flow-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  return tmp;
}

test('the shipped flow exposes both routes, recovery paths and matching cards', t => {
  const r = node([path.join(ROOT, 'cheapgpt.mjs'), 'flow'], temporaryProject(t));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const flow = JSON.parse(r.stdout);
  assert.deepEqual(flow, JSON.parse(fs.readFileSync(path.join(ROOT, 'flow.json'), 'utf8')));
  assert.deepEqual(flow.start, { DIRECT: 'BRIEF', PLAN: 'PLAN' });
  assert.deepEqual(flow.states, {
    BRIEF: ['LOOP', 'PLAN', 'STOPPED'], PLAN: ['LOOP', 'STOPPED'],
    LOOP: ['PLAN', 'ACCEPT', 'STOPPED'], ACCEPT: ['LOOP', 'PLAN', 'DONE', 'STOPPED'],
    DONE: [], STOPPED: [],
  });
  assert.deepEqual(flow.roles.sort(), ['dynamic', 'mechanical']);
  assert.deepEqual(flow.kinds.sort(), ['DETERMINISTIC', 'HYBRID', 'JUDGMENT']);
  const cards = path.join(ROOT, 'cards');
  const names = [...Object.keys(flow.states), ...flow.roles, 'planner', 'review']
    .map(name => name.toLowerCase() + '.md');
  assert.deepEqual(fs.readdirSync(cards).filter(f => f.endsWith('.md')).sort(), names.sort());
  for (const name of names) assert.ok(fs.readFileSync(path.join(cards, name), 'utf8').trim(), name);
});
test('the README flow diagram matches flow.json, and a changed flow.json fails the check', t => {
  const ok = node([path.join(ROOT, 'tools', 'flow-diagram.mjs'), '--check']);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const tmp = temporaryProject(t), flow = JSON.parse(fs.readFileSync(path.join(ROOT, 'flow.json'), 'utf8'));
  flow.states.LOOP = flow.states.LOOP.filter(state => state !== 'PLAN');
  fs.writeFileSync(path.join(tmp, 'flow.json'), JSON.stringify(flow)); fs.copyFileSync(path.join(ROOT, 'README.md'), path.join(tmp, 'README.md'));
  const bad = node([path.join(ROOT, 'tools', 'flow-diagram.mjs'), '--check', '--flow', path.join(tmp, 'flow.json'), '--readme', path.join(tmp, 'README.md')]);
  assert.equal(bad.status, 1); assert.match(bad.stderr, /differs from flow\.json/);
});

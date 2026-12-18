#!/usr/bin/env node
import fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const read = file => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
const flow = JSON.parse(read(new URL('./flow.json', import.meta.url)));
const [cmd = 'status', ...args] = process.argv.slice(2);
const [a,b,c] = args;
const file = 'cheapgpt/state.json', log = 'cheapgpt/events.jsonl';
const output = value => console.log(JSON.stringify(value));
function check(ok, message) { if (!ok) throw Error(message); }
const nonempty = x => typeof x === 'string' && !!x.trim();
function words(start = 0) {
  const value = args.slice(start).join(' ');
  check(nonempty(value), 'Missing text');
  return value;
}
function json(value) {
  check(nonempty(value),'Supply JSON via @cheapgpt/input.json or stdin (-). See --help.');
  try { return JSON.parse(value === '-' ? read(0) : value.startsWith('@') ? read(value.slice(1)) : value); }
  catch (err) { throw Error(err.message + ' Use @cheapgpt/input.json to preserve quotes.'); }
}

// Fingerprint working files including untracked inputs. Never change Git state.
function revision() {
  const hash = createHash('sha256');
  function visit(dir) {
    for (const name of fs.readdirSync(dir).sort()) {
      if (['.git','node_modules'].includes(name) ||
          (dir === '.' && ['cheapgpt','.cheapgpt'].includes(name))) continue;
      const path = dir + '/' + name, stat = fs.lstatSync(path);
      if (stat.isDirectory()) visit(path);
      else {
        const data = stat.isSymbolicLink() ? fs.readlinkSync(path) : fs.readFileSync(path);
        hash.update(JSON.stringify([path,stat.mode,Buffer.byteLength(data)])).update(data);
      }
    }
  }
  visit('.');
  return hash.digest('hex');
}
let s, rev, locked = false;
const event = {time:new Date().toISOString(), command:cmd, args, actor:'root',
  requestedRole:'root', observedRole:null, cost:null};
function transition(next) {
  check(flow.states[s.state]?.includes(next), 'Invalid transition from ' + s.state);
  s.state = next;
}
function outcomes() {
  return (s.spec?.outcomes || []).map(item => {
    const run = s.runs[item.id];
    return {...item, status:run?.revision === rev ? run.status : 'UNVERIFIED'};
  });
}
function missing() {
  return s.spec.assignments.filter(x => !s.builders[x.role]).map(x => x.role);
}
function status() {
  const items = outcomes();
  let next = {BRIEF:'brief', PLAN:'plan', ACCEPT:'accept', DONE:null, STOPPED:null}[s.state];
  if (s.state === 'LOOP') {
    next = missing().length || s.built !== rev ? 'build' :
      items.some(i => i.status === 'NOT_MET') ? 'repair' :
      items.some(i => i.status !== 'MET' && !reviewable(i)) ? 'run' :
      items.some(i => i.status !== 'MET') ? 'review-request' : 'verify';
  }
  if (s.state === 'ACCEPT' && s.verified !== rev) next = 'correct';
  const pending = s.pending?.revision === rev ? s.pending : null;
  if (pending) next = 'review';
  const progress = s.state === 'DONE' ? 'Accepted' : s.state === 'STOPPED' ? 'Stopped' :
    s.state === 'ACCEPT' && next === 'accept' ? 'Verified, awaiting acceptance' :
    ({brief:'Brief the dynamic builder',plan:'Settle the approach',build:'Build the assigned work',run:'Gather evidence',repair:'Repair a failed check',review:'Resume review','review-request':'Request independent review',verify:'Verify the result',correct:'Recheck the changed result'})[next];
  const line = s.route ? 'cheapGPT · '+s.route+' · '+progress : 'cheapGPT · Ready';
  return {line,open:items.filter(i=>i.status!=='MET').map(i=>i.id),pending:pending && {token:pending.token,ids:pending.ids,diagnostic:pending.diagnostic},
    builders:s.builders, lastNote:s.note, verifiedCurrent:!!rev && rev===s.verified,
    request:s.request, requestSource:s.requestSource, assignments:s.spec?.assignments, state:s.state,route:s.route,slug:s.slug,revision:rev,verified:s.verified,
    outcomes:items,next,attempts:s.attempts,reportedCost:s.cost,usage:s.usage};
}
function reviewable(item) {
  const run = s.runs[item.id];
  return item.kind !== 'DETERMINISTIC' && run?.revision === rev &&
    run.ready && !run.verdict;
}
function identity(id) {
  check(nonempty(id) && id === id.trim(), 'Actor ID required');
  return id.toLowerCase();
}
// Issue reports, only after the problem is resolved (task DONE or STOPPED). draft distills the local record; preview
// stores the exact bytes with their sha256 after a redaction scan; consent or decline quotes the owner's new turn and
// binds to that sha256; submit sends those bytes once to the sink configured in .cheapgpt/report-sink.json. Without
// that file nothing leaves the project: the owner files the approved report themselves.
const ISSUE_DIR = 'cheapgpt/issue', SINK = '.cheapgpt/report-sink.json';
const digest = text => createHash('sha256').update(text, 'utf8').digest('hex');
const LEAKS = [
  ['absolute path', /(?:\b[A-Za-z]:[\\/](?:Users|home|Documents)|\/(?:Users|home)\/)[^\s'"`)]+/g],
  ['email address', /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g],
  ['credential', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|xox[abp]-[\w-]{10,})\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
  ['secret assignment', /\b(?:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S{6,}/gi],
];
// Beyond what the sink checks: this machine's project, home and temp folders in native, slash and MSYS (/c/...) form,
// and other absolute system paths.
const localRoots = () => [...new Set([process.cwd(), os.homedir(), os.tmpdir()].filter(p => p && p.length > 3)
  .flatMap(p => { const slash = p.replaceAll('\\', '/'); return [p, slash, slash.replace(/^([A-Za-z]):/, (_, d) => '/' + d.toLowerCase())]; }))].sort((x, y) => y.length - x.length);
const SYSTEM_PATH = /(?<![\w.~-])\/(?:tmp|var|private|opt|mnt|srv|root|[a-z])\/[^\s'"`)]+/g;
function leaks(text) {
  const found = [];
  for (const [kind, re] of LEAKS) for (const m of text.matchAll(re)) found.push({kind, at: m.index, sample: m[0].slice(0, 6) + '…'});
  for (const root of localRoots()) { const at = text.indexOf(root); if (at >= 0) found.push({kind: 'local path', at, sample: root.slice(0, 6) + '…'}); }
  for (const m of text.matchAll(SYSTEM_PATH)) found.push({kind: 'local path', at: m.index, sample: m[0].slice(0, 6) + '…'});
  return found;
}
function redact(text, max = 240) {
  let out = String(text ?? '');
  for (const root of localRoots()) out = out.split(root).join('<project>');
  for (const [kind, re] of LEAKS) out = out.replace(re, '<' + kind + '>');
  out = out.replace(SYSTEM_PATH, '<path>');
  out = out.replace(/\s+/g, ' ').trim();
  return out.length > max ? out.slice(0, max) + '…' : out;
}
function insideProject(rel) {
  const full = path.resolve(rel), root = path.resolve('.');
  check(full.startsWith(root + path.sep), SINK + ' may only name paths inside the project: ' + rel);
  return full;
}
function sinkConfig() {
  if (!fs.existsSync(SINK)) return null;
  let cfg;
  try { cfg = JSON.parse(read(SINK)); } catch (err) { throw Error(SINK + ' is not valid JSON: ' + err.message); }
  const argv = x => Array.isArray(x) && x.length > 0 && x.every(nonempty);
  check(argv(cfg?.command), SINK + ': command must be a nonempty argument array; the report goes to its stdin');
  check(cfg.preview === undefined || argv(cfg.preview), SINK + ': preview must be an argument array');
  const i = cfg.command.indexOf('--consent');
  const consent = cfg.consent ?? (i >= 0 ? cfg.command[i + 1] : null);
  if (consent) insideProject(consent);
  return {command: cfg.command, preview: cfg.preview ?? null, consent};
}
function taskEvents() {
  return fs.existsSync(log) ? read(log).split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(e => e.task === s.task) : [];
}
const firstLine = text => redact(String(text ?? '').split('\n').map(x => x.trim()).find(Boolean) ?? '', 200);
const shown = argv => redact((argv || []).map(a => /[\\/]/.test(a) && path.isAbsolute(a) ? path.basename(a) : a).join(' '), 160);
// A report goes upstream only for a transferable cheapGPT workflow failure, never for the product defect the task fixed.
// The engine cannot judge transfer: the root states it in a finding and cites the record events that support it.
// issue draft lists the citable events; issue draft @finding.json checks the finding against the record and renders
// the only report that issue preview accepts. A finding with "transferable": false ends reporting: no draft, no preview.
function evidenceEvents() {
  const list = [];
  let decided = false; // owner turns after the decision (asking for this report, consenting) are not part of the problem
  taskEvents().forEach((e, i) => {
    const n = i + 1, at = (e.time || '').slice(11, 19);
    if (e.command !== 'issue') {
      if (e.refusal) list.push({n, line: at + ' the engine refused `' + e.command + '`: ' + redact(e.refusal, 200)});
      else if (e.command === 'turn' && e.actor === 'user' && !decided && e.prompt !== s.acceptance) list.push({n, line: at + ' owner turn: "' + redact(e.prompt, 200) + '"'});
      else if (e.run && (e.run.exit !== 0 || e.run.error || !e.run.ready))
        list.push({n, line: at + ' run ' + e.args[0] + ' `' + shown(e.run.command) + '` ' + (e.run.error ? 'failed to run: ' + redact(e.run.error, 160) :
          e.run.exit !== 0 ? 'exited ' + e.run.exit + ': ' + firstLine(e.run.stderr || e.run.stdout) : e.run.after !== e.run.revision ? 'changed the candidate while it ran' : 'produced no output')});
      else if (e.command === 'review' && Array.isArray(e.verdicts) && e.verdicts.some(v => v?.status === 'NOT_MET'))
        list.push({n, line: at + ' reviewer found ' + e.verdicts.filter(v => v?.status === 'NOT_MET').map(v => v.id + ' NOT_MET: ' + redact(v.reason, 160)).join('; ')});
      else if (['correct', 'replan', 'stop'].includes(e.command)) list.push({n, line: at + ' ' + e.command + ' by the root: ' + redact(e.args.join(' '), 200)});
    }
    if (['DONE', 'STOPPED'].includes(e.after) && !e.refusal) decided = true;
  });
  return list;
}
const FINDING = {transferable: 'true only for a cheapGPT workflow failure that would recur in another project; false for a product-only defect',
  judgment: 'why it transfers to other projects, or why it is product-only', title: 'one line naming the workflow failure',
  goal: 'what the workflow step was meant to achieve, stated without this project', evidence: ['numbers of the listed record events that show it'],
  sequence: [{action: 'what was done, in reproducible terms', expected: 'what the workflow should have done', observed: 'what it did'}],
  cause: {supported: 'the earliest cause the cited events support', evidence: ['subset of evidence'], uncertainty: 'what the record leaves open, or none'},
  remedy: {change: 'the step, change or workaround that worked', proof: 'the observation showing it worked'},
  condition: 'the general condition under which it recurs', regression: {check: 'a check that tells the defect apart from its fix', before: 'its result with the defect', after: 'its result once fixed'},
  attribution: {owner: 'what the owner discovered or decided', agents: 'what the root and its workers did'}};
function installed() {
  try { const st = JSON.parse(read('.cheapgpt/state.json')); return {edition: st.edition || 'unknown', profile: st.profile || 'unknown'}; }
  catch { return {edition: 'unknown', profile: 'unknown'}; }
}
function renderFinding(f) {
  const text = (v, name) => { check(nonempty(v), 'The finding needs ' + name + ' (see the schema from issue draft)'); return v.trim(); };
  const obj = (v, name) => { check(v && typeof v === 'object' && !Array.isArray(v), 'The finding needs ' + name + ' as an object'); return v; };
  const listed = new Map(evidenceEvents().map(e => [e.n, e.line]));
  const refs = (v, name) => {
    check(Array.isArray(v) && v.length && v.every(n => Number.isInteger(n)), 'The finding needs ' + name + ' as a nonempty array of event numbers');
    for (const n of v) check(listed.has(n), name + ' cites event ' + n + ', which is not a citable event of this task. Run issue draft for the list');
    return [...new Set(v)];
  };
  const evidence = refs(f.evidence, 'evidence'), cause = obj(f.cause, 'cause'), causeRefs = refs(cause.evidence, 'cause.evidence');
  check(causeRefs.every(n => evidence.includes(n)), 'cause.evidence must be part of evidence');
  check(Array.isArray(f.sequence) && f.sequence.length, 'The finding needs sequence as a nonempty array of {action, expected, observed}');
  const steps = f.sequence.map((x, i) => [(i + 1) + '. ' + text(x?.action, 'sequence[' + i + '].action'),
    '   Expected: ' + text(x.expected, 'sequence[' + i + '].expected'), '   Observed: ' + text(x.observed, 'sequence[' + i + '].observed')].join('\n'));
  const remedy = obj(f.remedy, 'remedy'), regression = obj(f.regression, 'regression'), who = obj(f.attribution, 'attribution'), {edition, profile} = installed();
  return ['# ' + text(f.title, 'title'), '',
    'cheapGPT ' + flow.version + ', ' + edition + ' edition, ' + profile + ' profile; ' + s.route + ' route, task ' + (s.state === 'DONE' ? 'accepted by the owner' : 'stopped') + '.', '',
    '## Goal', text(f.goal, 'goal'), '',
    '## Steps to reproduce', ...steps, '',
    '## Cause', 'Supported by events ' + causeRefs.map(n => '#' + n).join(', ') + ': ' + text(cause.supported, 'cause.supported'),
    'Uncertain: ' + text(cause.uncertainty, 'cause.uncertainty'), '',
    '## Remedy and proof', text(remedy.change, 'remedy.change'), 'Proof: ' + text(remedy.proof, 'remedy.proof'), '',
    '## General condition', text(f.condition, 'condition'), 'Why it transfers: ' + text(f.judgment, 'judgment'), '',
    '## Regression check', text(regression.check, 'regression.check'), 'With the defect: ' + text(regression.before, 'regression.before'),
    'Once fixed: ' + text(regression.after, 'regression.after'), '',
    '## Who did what', 'Owner: ' + text(who.owner, 'attribution.owner'), 'Agents: ' + text(who.agents, 'attribution.agents'), '',
    '## Engine record', ...evidence.map(n => '- #' + n + ' ' + listed.get(n)), ''].join('\n');
}
function draftIssue(source) {
  const listed = evidenceEvents(), draftFile = ISSUE_DIR + '/draft.md';
  if (!source) {
    if (!listed.length) return {substantiated: false, state: s.state, slug: s.slug,
      message: 'Nothing substantiated to report: this task record has no refusal, failed check, NOT_MET verdict, correction, replan, stop or owner turn during the work. Tell the owner so instead of writing a report.'};
    return {substantiated: 'judge', events: listed, finding: FINDING,
      next: 'Report only a transferable cheapGPT workflow failure: a defect in the engine, cards, profile or hooks that would recur in another project. ' +
        'A product defect the task found and fixed is not reportable. Write your judgment as JSON with this schema under cheapgpt/issue/ and run issue draft @that-file. ' +
        'For a product-only resolution write {"transferable": false, "judgment": "why"}: nothing is drafted or previewed. State facts so a maintainer can reproduce them without this project; no absolute paths, emails, credentials, raw logs or transcripts.'};
  }
  check(source.startsWith('@'), 'issue draft [@finding.json]');
  const f = json(source);
  check(f && typeof f === 'object' && typeof f.transferable === 'boolean', 'The finding needs "transferable": true or false');
  check(nonempty(f.judgment), 'The finding needs judgment: why it transfers, or why it is product-only');
  fs.rmSync(draftFile, {force: true});
  if (!f.transferable) {
    s.issue = {status: 'product-only', judgment: redact(f.judgment, 400), at: event.time};
    return {substantiated: false, method: false, judgment: s.issue.judgment,
      message: 'Product-only resolution: no transferable cheapGPT workflow failure. Tell the owner there is nothing to report upstream; show no report preview.'};
  }
  const text = renderFinding(f), found = leaks(text);
  if (found.length) { process.exitCode = 1; return {leaks: found, next: 'Redact these details from the finding (project-relative terms, no emails, credentials, raw logs or transcripts) and run issue draft again.'}; }
  fs.mkdirSync(ISSUE_DIR, {recursive: true});
  fs.writeFileSync(draftFile, text);
  s.issue = {status: 'drafted', draftSha: digest(text), at: event.time};
  return {substantiated: true, method: true, draft: draftFile, report: text,
    next: 'Read the draft against the record. To change it, revise the finding and run issue draft again. Then issue preview.'};
}
function reportText(source) {
  check(!source || source === '@' + ISSUE_DIR + '/draft.md', 'issue preview takes only the draft rendered by issue draft @finding.json. To change the report, revise the finding and draft again.');
  check(s.issue?.draftSha && s.issue.status !== 'product-only', s.issue?.status === 'product-only' ?
    'Product-only resolution: there is no method finding to preview. Tell the owner nothing is reported.' :
    'No method finding drafted: run issue draft, judge transfer, then issue draft @finding.json');
  const text = fs.existsSync(ISSUE_DIR + '/draft.md') ? fs.readFileSync(ISSUE_DIR + '/draft.md', 'utf8') : '';
  check(digest(text) === s.issue.draftSha, 'The draft changed after issue draft. Revise the finding and draft again');
  return text;
}
function ownerReply(sub) {
  check(s.issue?.status === 'previewed', 'Preview the report first: issue preview, then ask the owner once');
  check(s.turn > s.issue.previewTurn, 'Show the preview and quote the owner\'s new turn exactly');
  check(words(1) === s.prompt, 'Quote the owner\'s new turn exactly. Recorded turn: ' + JSON.stringify(s.prompt));
  const text = fs.readFileSync(s.issue.file, 'utf8');
  check(digest(text) === s.issue.sha256, 'The previewed report changed after the preview. Preview again and ask again');
  return {approved: sub === 'consent', by: 'owner', sha256: s.issue.sha256, at: event.time, reply: s.prompt, turn: s.turn, task: s.task};
}
function issue() {
  check(['DONE', 'STOPPED'].includes(s.state), 'Report a problem only after it is resolved: accept or stop the task first');
  event.actor = 'root';
  event.requestedRole = 'root';
  if (a === 'draft') return draftIssue(b);
  if (a === 'preview') {
    const text = reportText(b);
    check(nonempty(text), 'Empty report');
    const sha = digest(text), found = leaks(text), cfg = sinkConfig();
    if (cfg?.preview) {
      const r = spawnSync(cfg.preview[0], cfg.preview.slice(1), {input: text, encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024});
      event.sinkPreview = {command: cfg.preview, exit: r.status, stdout: r.stdout, stderr: r.stderr, error: r.error?.message};
      check(!r.error && r.status === 0, 'The sink preview failed: ' + (r.error?.message || r.stderr || r.status));
      let seen;
      try { seen = JSON.parse(r.stdout); } catch { throw Error('The sink preview did not print JSON'); }
      check(seen.sha256 === sha, 'The sink preview hashed different bytes (' + seen.sha256 + ' != ' + sha + ')');
      for (const leak of seen.leaks || []) found.push({...leak, by: 'sink'});
    }
    if (found.length) {
      process.exitCode = 1;
      return {sha256: sha, leaks: found, consentable: false,
        next: 'Redact these details (project-relative paths, no emails, credentials, raw logs or transcripts) and preview again. Do not ask for consent on this text.'};
    }
    fs.mkdirSync(ISSUE_DIR, {recursive: true});
    const file = ISSUE_DIR + '/' + sha + '.md';
    fs.writeFileSync(file, text);
    s.issue = {status: 'previewed', draftSha: s.issue.draftSha, sha256: sha, bytes: Buffer.byteLength(text), file, previewTurn: s.turn, previewedAt: event.time};
    return {sha256: sha, bytes: s.issue.bytes, report: text, leaks: [],
      sink: cfg ? 'configured in ' + SINK + ': ' + cfg.command.join(' ') : 'none: nothing is sent; after consent the owner files this report themselves',
      next: 'Show the owner this exact report and its sha256 and ask once whether to send it. On their reply use issue consent "exact reply" or issue decline "exact reply". Never submit without consent.'};
  }
  if (a === 'consent') {
    const record = ownerReply('consent'), cfg = sinkConfig(), files = [ISSUE_DIR + '/consent-' + record.sha256 + '.json'];
    if (cfg?.consent) files.push(cfg.consent);
    for (const target of files) {
      fs.mkdirSync(path.dirname(path.resolve(target)), {recursive: true});
      fs.writeFileSync(target, JSON.stringify(record, null, 1) + '\n');
    }
    s.issue = {...s.issue, status: 'consented', consent: record, consentFiles: files};
    return {consented: record.sha256, files, next: cfg ? 'issue submit sends exactly the previewed bytes once' : 'No sink is configured: give the owner ' + s.issue.file + ' to file themselves'};
  }
  if (a === 'decline') {
    const record = ownerReply('decline');
    s.issue = {...s.issue, status: 'declined', decision: record};
    return {declined: record.sha256, sent: false, next: 'Nothing was sent and no consent was recorded. Do not ask again unless the owner asks.'};
  }
  check(a === 'submit', 'issue draft [@finding.json] | preview | consent "exact reply" | decline "exact reply" | submit');
  check(s.issue?.status === 'consented', s.issue?.status === 'submitted' ? 'Already submitted; one consent sends once' :
    'Submit needs the owner\'s consent to the previewed report: issue preview, ask, then issue consent');
  const cfg = sinkConfig();
  check(cfg, 'No report sink is configured (' + SINK + '). cheapGPT never contacts a tracker by itself: give the owner ' + s.issue.file + ' to file themselves.');
  const text = fs.readFileSync(s.issue.file, 'utf8'), sha = digest(text);
  check(sha === s.issue.sha256 && s.issue.consent?.sha256 === sha, 'The report changed after consent. Preview again and ask again');
  check(!leaks(text).length, 'The report holds private details. Redact, preview again and ask again');
  if (cfg.consent) {
    let given = null;
    try { given = JSON.parse(read(cfg.consent)); } catch {}
    check(given?.sha256 === sha && given.approved === true, 'The consent record at ' + cfg.consent + ' does not cover this report. Ask again');
  }
  const r = spawnSync(cfg.command[0], cfg.command.slice(1), {input: text, encoding: 'utf8', timeout: 60000, maxBuffer: 1024 * 1024});
  const sink = {command: cfg.command, exit: r.status, stdout: r.stdout, stderr: r.stderr, error: r.error?.message, sha256: sha};
  event.sink = sink;
  if (!r.error && r.status === 0) {
    s.issue = {...s.issue, status: 'submitted', submittedAt: event.time, sink};
    return {submitted: sha, sink: sink.stdout.trim()};
  }
  s.issue = {...s.issue, status: 'refused', refusedAt: event.time, sink};
  process.exitCode = 1;
  return {refused: true, sha256: sha, sink: (sink.stdout || sink.stderr || sink.error || '').trim(),
    next: 'The sink refused the report. Redact what it names, issue preview again and ask the owner again. The earlier consent covers only the earlier bytes.'};
}

function execute() {
  if (cmd === 'turn') {
    const text = args.length ? words() : fs.readFileSync(0,'utf8');
    const checkCode = /^cheapGPT check ([a-f0-9]{12})$/.exec(text.trim())?.[1];
    if (checkCode && process.env.CHEAPGPT_TURN_SOURCE === 'hook') {
      event.command='hook-receipt';
      event.origin='hook';
      s.lastHook=event.time;
      s.hookReceipt={code:checkCode,time:event.time};
      return {check:checkCode};
    }
    s.prompt = text;
    check(nonempty(s.prompt),'Missing prompt');
    event.prompt = s.prompt;
    s.turn++;
    event.origin = process.env.CHEAPGPT_TURN_SOURCE === 'hook' ? 'hook' : 'manual';
    s.promptHook=event.origin==='hook' ? event.time : null;
    if (event.origin==='hook') s.lastHook=event.time;
    event.actor = 'user';
    event.requestedRole = null;
    return {turn:s.turn,state:s.state,slug:s.slug};
  }
  if (cmd === 'init') {
    check(!s.state || ['DONE','STOPPED'].includes(s.state), 'Task already active');
    const usage = 'init DIRECT|PLAN slug reason [--request FILE[#Heading]]';
    const at = args.indexOf('--request'), rest = args.slice(2).filter((x,i) => at < 0 || (i+2 !== at && i+2 !== at+1));
    check(Object.hasOwn(flow.start,a) && nonempty(b) && b !== '--request' && rest.some(nonempty), usage);
    // The owner's turn stays the receipt; an external task file may supply the request text.
    let request = s.prompt, requestSource = null;
    if (at >= 0) {
      const [name, heading] = (args[at+1] || '').split('#');
      const full = path.resolve(name || '.'), rel = path.relative('.', full);
      check(nonempty(name) && rel && !rel.startsWith('..') && !path.isAbsolute(rel) && fs.statSync(full, {throwIfNoEntry:false})?.isFile(),
        'The --request file must exist inside the project. ' + usage);
      const text = read(full);
      request = text;
      if (heading !== undefined) {
        const lines = text.split(/\r?\n/), start = lines.findIndex(l => /^#{1,6}\s/.test(l) && l.replace(/^#+\s+/, '').trim() === heading.trim());
        check(nonempty(heading) && start >= 0, 'No markdown heading "' + heading + '" in ' + rel);
        const level = lines[start].match(/^#+/)[0].length;
        const end = lines.findIndex((l, i) => i > start && (l.match(/^(#{1,6})\s/)?.[1].length ?? 7) <= level);
        request = lines.slice(start + 1, end < 0 ? undefined : end).join('\n').trim();
      }
      check(nonempty(request), 'The requested task text is empty');
      requestSource = {file: rel.split(path.sep).join('/'), section: heading ?? null, sha256: digest(request)};
    }
    s = {version:flow.version,task:randomUUID(),state:flow.start[a],route:a,slug:b,
      reason:rest.join(' '),prompt:s.prompt,turn:s.turn,request,requestSource,receipt:{turn:s.turn,prompt:s.prompt ?? null,hook:s.promptHook ?? null},
      promptHook:s.promptHook,lastHook:s.lastHook,hookReceipt:s.hookReceipt,actors:['root','user'],
      attempts:0,usage:[],cost:null,runs:{},builders:{}};
    event.flow = flow;
    return;
  }
  if (cmd === 'issue') return issue();
  check(s.state && flow.states[s.state]?.length, 'No active task');
  if (cmd === 'stop') { s.stop = words(); transition('STOPPED'); return; }
  if (cmd === 'note') { s.note = words(); return; }
  if (cmd === 'usage') {
    const data = json(b);
    check(nonempty(a) && data && typeof data === 'object' && !Array.isArray(data),'usage ROLE JSON');
    for (const key of ['tokens','cost']) if (data[key] != null)
      check(Number.isFinite(data[key]) && data[key]>=0,'Invalid usage');
    s.usage.push({...data,role:a});
    if (data.cost != null) s.cost = (s.cost ?? 0) + data.cost;
    Object.assign(event,{requestedRole:a,observedRole:data.observedRole ?? null,
      cost:data.cost ?? null,usage:data});
    return;
  }
  if (cmd === 'replan') {
    s.replan = words();
    transition('PLAN');
    s.route = 'PLAN';
    s.pending = null;
    return;
  }
  if (cmd === 'brief' || cmd === 'plan') {
    check(s.state === cmd.toUpperCase(),'Expected ' + s.state);
    const spec = json(a);
    event.spec = spec;
    check([spec.goal,spec.source,spec.scope].every(nonempty),'Need goal, source and scope');
    if (cmd === 'plan') {
      if (b) spec.planner = b;
      check(spec.suggestions === undefined || (Array.isArray(spec.suggestions) && spec.suggestions.every(nonempty)), 'Expected optional suggestions array');
      const planner = identity(spec.planner);
      check((!s.actors.includes(planner) || s.spec?.planner?.toLowerCase() === planner) &&
        nonempty(spec.approach),'Independent planner and approach required');
      event.actor = planner;
      event.requestedRole = 'planner';
      s.actors.push(planner);
    }
    check(Array.isArray(spec.assignments) && spec.assignments.length &&
      spec.assignments.every(x => flow.roles.includes(x.role) && nonempty(x.brief) &&
        (cmd === 'plan' || x.role === 'dynamic')), 'Invalid assignment or DIRECT requires dynamic');
    const ids = new Set();
    check(Array.isArray(spec.outcomes) && spec.outcomes.some(x => x.integrated === true),'Integrated proof required');
    for (const x of spec.outcomes) {
      check([x.id,x.input,x.proof].every(nonempty) && !ids.has(x.id) &&
        !(x.id in Object.prototype) && flow.kinds.includes(x.kind),'Invalid or duplicate outcome');
      if (cmd === 'plan') check(Array.isArray(x.settled) && x.settled.length && x.settled.every(nonempty),
        'Each planned outcome needs settled decisions as a nonempty string array');
      if (x.command !== undefined) check(Array.isArray(x.command) && x.command.length &&
        x.command.every(v => typeof v === 'string'),'Expected command argument array');
      ids.add(x.id);
    }
    // Probe only the capability needed to obtain proof. This earns no outcome credit.
    if (Array.isArray(spec.probe)) {
      const [program,...argv] = spec.probe;
      check(nonempty(program) && argv.every(v=>typeof v==='string'),'Invalid probe arguments');
      const r=spawnSync(program,argv,{encoding:'utf8',timeout:15000,maxBuffer:1024*1024});
      event.probe={command:spec.probe,exit:r.status,stdout:r.stdout,stderr:r.stderr,error:r.error?.message};
      check(!r.error && r.status===0,'Proof capability unavailable or silent: the probe '+(r.error ? 'could not run: '+r.error.message : 'exited '+r.status)+
        '. Inspect audit, choose a feasible approach or report the blocker.');
      check(nonempty((r.stdout||'')+(r.stderr||'')),'Proof capability unavailable or silent: the probe exited 0 but printed nothing. '+
        'A probe must print what it observed to stdout or stderr (the checked value, version or a marker line); a silent success is refused.');
    } else {
      check(nonempty(spec.probe?.observation) && nonempty(spec.probe?.source),
        'Need probe: executable argument array or {source, observation} for an observed capability. See --help.');
      event.probe=spec.probe;
    }
    s.spec = spec;
    s.builders = {};
    s.runs = {};
    s.built = null;
    transition('LOOP');
    return;
  }
  if (cmd === 'correct') {
    check(s.state === 'ACCEPT','Expected ACCEPT');
    s.correction = words();
    s.built = null;
    s.runs = {};
    transition('LOOP');
    return;
  }
  if (cmd === 'accept') {
    check(s.state === 'ACCEPT' && s.verified === rev,'Verify current candidate first');
    check(s.turn > s.presented,'Quote a new user turn exactly');
    check(words() === s.prompt,'Quote a new user turn exactly including attachments. Recorded turn: '+JSON.stringify(s.prompt));
    s.acceptance = s.prompt;
    transition('DONE');
    return;
  }
  check(s.state === 'LOOP','Expected LOOP');
  if (cmd === 'build') {
    const actor = identity(b);
    event.actor = actor;
    event.requestedRole = a;
    check(s.spec.assignments.some(x => x.role === a),'Unassigned builder');
    check(!s.actors.includes(actor) || s.builders[a] === actor,'Conflicting actor');
    event.evidence = words(2);
    s.builders[a] = actor;
    s.actors.push(actor);
    s.built = rev;
    s.pending = null;
    event.attempt = ++s.attempts;
    return;
  }
  check(!missing().length && s.built === rev,'Record builders for current candidate');
  if (cmd === 'run') {
    const item = outcomes().find(i => i.id === a);
    check(item && b === '--' && nonempty(c),'run ID -- executable args...');
    if (item.command) check(JSON.stringify(item.command) === JSON.stringify(args.slice(2)),
      'Run the command specified for this outcome');
    const result = spawnSync(c,args.slice(3),{encoding:'utf8',timeout:120000,maxBuffer:16*1024*1024});
    const {stdout,stderr,status:exit,signal,error} = result;
    const after = revision();
    const ready = after === rev && !error && exit === 0 && nonempty((stdout || '')+(stderr || ''));
    const verdict = after !== rev || error || exit == null ? 'UNVERIFIED' :
      exit !== 0 ? 'NOT_MET' : ready && item.kind === 'DETERMINISTIC' ? 'MET' : 'UNVERIFIED';
    const run = {revision:rev,after,command:args.slice(2),stdout,stderr,exit,signal,
      error:error?.message,ready,status:verdict,attempt:s.attempts};
    event.run = run;
    s.runs[a] = run;
    s.pending = null;
    rev = after;
    if (!ready) process.exitCode = 1;
    return {...run,next:status().next,why:ready ? undefined : after!==run.revision ? 'Candidate changed during check' : error?.message || (exit===0 ? 'No observable output. Run the actual proof and capture its result.' : 'Check failed')};
  }
  if (cmd === 'review-request') {

    const diagnostic = a === '--diagnostic';
    check(!a || diagnostic,'Use review-request [--diagnostic]');
    if (s.pending?.packet && s.pending.revision===rev && s.pending.diagnostic===diagnostic) return s.pending.packet;
    const items = outcomes().filter(i=>diagnostic ? i.status==='UNVERIFIED' && !reviewable(i) : reviewable(i)).map(({id,kind,input,proof,settled,integrated}) => {
      const {command,stdout,stderr,exit} = s.runs[id]?.revision === rev ? s.runs[id] : {};
      return {id,kind,input,proof,settled,integrated,command,stdout,stderr,exit};
    });
    check(items.length,diagnostic ? 'No missing evidence to diagnose' : 'No judgments ready. Run the proof or use review-request --diagnostic to investigate missing evidence.');
    const token = randomUUID();
    s.pending = {token,diagnostic,revision:rev,ids:items.map(i => i.id)};
    return s.pending.packet = {token,diagnostic,allowed:diagnostic?['NOT_MET','UNVERIFIED']:['MET','NOT_MET','UNVERIFIED'],revision:rev,goal:s.spec.goal,scope:s.spec.scope,items};
  }
  if (cmd === 'review') {
    const actor = identity(a);
    event.actor = actor;
    event.requestedRole = 'reviewer';
    check(!s.actors.includes(actor),'Fresh independent reviewer required');
    check(s.pending && s.pending.token === b && s.pending.revision === rev,'Stale review request');
    const verdicts = json(c), ids = new Set(s.pending.ids);
    event.verdicts = verdicts;
    check(Array.isArray(verdicts) && verdicts.every(v => ids.delete(v.id) &&
      ['MET','NOT_MET','UNVERIFIED'].includes(v.status) && nonempty(v.reason)) &&
      !ids.size,'Cover exactly the requested items with reasons');
    check(!s.pending.diagnostic || !verdicts.some(v=>v.status==='MET'),'Diagnostics cannot grant credit');
    event.diagnostic=s.pending.diagnostic;
    for (const v of verdicts) {
      if(s.runs[v.id]?.revision!==rev) s.runs[v.id]={revision:rev,ready:false};
      Object.assign(s.runs[v.id],{status:v.status,verdict:v,reviewer:actor});
    }
    s.actors.push(actor);
    s.pending = null;
    return;
  }
  check(cmd === 'verify','Unknown command');
  check(outcomes().every(i => i.status === 'MET'),'Open outcomes');
  s.verified = rev;
  s.presented = s.turn;
  transition('ACCEPT');
}

try {
  if (cmd === 'version') { console.log(flow.version); process.exit(0); }
  if (['help','--help','-h'].includes(cmd)) {
    output({version: flow.version, input:"JSON via '@cheapgpt/file.json' or - for stdin",
      init:'init DIRECT|PLAN slug reason [--request FILE[#Heading]]: without --request the recorded owner turn is the request; with it the file, or its bounded markdown section under Heading, is the request and the owner turn stays the receipt',brief:{goal:'string',scope:'string',source:'string',
        probe:'[executable,...args] that exits 0 and prints what it observed (a silent success is refused), or {source,observation}, establishing that proof is feasible',
        assignments:[{role:'dynamic',brief:'string'}],
        outcomes:[{id:'unique',input:'string',proof:'observable result',kind:flow.kinds,integrated:true,command:'optional argv array'}]},
      plan:"plan '@cheapgpt/plan.json' ACTOR. Brief fields plus approach, optional suggestions string array, settled (required string array on each outcome). Dynamic and/or mechanical.",
      loop:['packet ROLE','build ROLE ACTOR evidence','run ID -- executable args','review-request [--diagnostic]','review ACTOR TOKEN "@cheapgpt/verdicts.json"','verify'],
      recovery:['report','audit','note reason','correct reason','replan reason','stop reason'],
      records:['hook-check --after ISO_TIMESTAMP','hook-check CODE','turn [exact text or stdin]','usage ROLE "@cheapgpt/usage.json"','accept "exact new user reply"'],
      issue:{when:'only after the task is DONE or STOPPED, when the owner asks to report a problem met; only a transferable cheapGPT workflow failure is reported, never a product-only defect',
        steps:['issue draft (lists citable record events and the finding schema)','issue draft @cheapgpt/issue/finding.json (transferable false ends reporting)','issue preview','issue consent "exact owner reply" | issue decline "exact owner reply"','issue submit'],
        sink:'.cheapgpt/report-sink.json {"command":[argv; reads the report on stdin],"preview":[optional argv],"consent":"optional path for the consent record"}; without it nothing is sent'}});
    process.exit(0);
  }
  if (cmd === 'doctor') {
    output({error:'Run node "<installer path>/install.mjs" doctor --project . from the project folder.'});
    process.exit(1);
  }
  if (cmd === 'hook-check') {
    const record = fs.existsSync(file) ? JSON.parse(read(file)) : {};
    if (a==='--after') {
      const time=record.promptHook;
      const confirmed=!!time && time===record.lastHook && Date.parse(time)>Date.parse(b);
      output({confirmed,time:confirmed?time:null,prompt:confirmed?record.prompt:null});
      process.exit(0);
    }
    const receipt = record.hookReceipt;
    const confirmed = !!a && receipt?.code===a;
    output({confirmed, time:confirmed ? receipt.time : null});
    process.exit(0);
  }
  if (cmd === 'flow') { output(flow); process.exit(0); }
  fs.mkdirSync('cheapgpt',{recursive:true});
  const query = ['status','hook','audit','report','packet'].includes(cmd);
  if (!query) {
    fs.closeSync(fs.openSync('cheapgpt/write.lock','wx'));
    locked = true;
  }
  s = fs.existsSync(file) ? JSON.parse(read(file)) : {state:null,turn:0};
  check(!s.state || s.task,'Legacy task record. Finish the old task with the old version and archive cheapgpt/ outside the project before starting a new task.');
  rev = event.revision = cmd === 'turn' ? null : revision();
  event.before = s.state;
  if (cmd === 'packet') {
    const assignment=s.spec?.assignments.find(x=>x.role===a);
    check(s.state==='LOOP' && assignment && flow.roles.includes(a),'Choose an assigned builder in LOOP');
    output({role:a,card:read(new URL('./cards/'+a+'.md',import.meta.url)),goal:s.spec.goal,scope:s.spec.scope,
      source:s.spec.source,approach:s.spec.approach,suggestions:s.spec.suggestions,brief:assignment.brief,outcomes:s.spec.outcomes});
  } else if (cmd === 'report') {
    const events=fs.existsSync(log)?read(log).trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)).filter(e=>e.task===s.task):[];
    const calls=events.filter(e=>!e.refusal && ['plan','build','review'].includes(e.command));
    const roles = [...new Set(['root',...calls.map(e=>e.requestedRole)])];
    const usageUnknown = roles.filter(role=>!s.usage?.some(x=>x.role===role && (x.tokens!=null || x.cost!=null)));
    const attempts=calls.map(e=>({role:e.requestedRole,actor:e.actor,time:e.time}));
    output({...status(),lastHook:s.lastHook??null,recordedWork:attempts,usageUnknown,
      costBasis:'Reported amounts only. Missing usage is unknown.',
      issue:s.issue ? {status:s.issue.status,sha256:s.issue.sha256,file:s.issue.file} : null,
      outstanding:outcomes().filter(i=>i.status!=='MET').map(i=>({id:i.id,proof:i.proof,
        reason:s.runs[i.id]?.revision!==rev?'No current run':s.runs[i.id].verdict?.reason || s.runs[i.id].error || (s.runs[i.id].ready?'Needs review':'Check failed or produced no evidence')}))});
  } else if (cmd === 'audit') {
    output({record:s,status:status(),events:fs.existsSync(log) ?
      read(log).split('\n').filter(Boolean).map(line => JSON.parse(line)) : []});
  } else if (query) output(status());
  else {
    const result = execute() ?? status();
    fs.writeFileSync(file+'.tmp',JSON.stringify(s,null,2));
    fs.renameSync(file+'.tmp',file);
    event.after = s.state;
    event.result = result;
    output(result);
  }
} catch (error) {
  event.refusal = error.message;
  process.exitCode = 1;
  output({error:error.message});
} finally {
  if (locked) {
    try {
      fs.appendFileSync(log,JSON.stringify({...event,task:s?.task,finished:new Date().toISOString()})+'\n');
    } finally { fs.unlinkSync('cheapgpt/write.lock'); }
  }
}

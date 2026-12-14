#!/usr/bin/env node
import fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';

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
    request:s.request, assignments:s.spec?.assignments, state:s.state,route:s.route,slug:s.slug,revision:rev,verified:s.verified,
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
    check(Object.hasOwn(flow.start,a) && nonempty(b), 'init DIRECT|PLAN slug reason');
    s = {version:flow.version,task:randomUUID(),state:flow.start[a],route:a,slug:b,
      reason:words(2),prompt:s.prompt,turn:s.turn,request:s.prompt,promptHook:s.promptHook,lastHook:s.lastHook,hookReceipt:s.hookReceipt,actors:['root','user'],
      attempts:0,usage:[],cost:null,runs:{},builders:{}};
    event.flow = flow;
    return;
  }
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
      check(!r.error && r.status===0 && nonempty((r.stdout||'')+(r.stderr||'')),
        'Proof capability unavailable or silent. Inspect audit, choose a feasible approach or report the blocker.');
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
      init:'init DIRECT|PLAN slug reason',brief:{goal:'string',scope:'string',source:'string',
        probe:'[executable,...args] or {source,observation} establishing that proof is feasible',
        assignments:[{role:'dynamic',brief:'string'}],
        outcomes:[{id:'unique',input:'string',proof:'observable result',kind:flow.kinds,integrated:true,command:'optional argv array'}]},
      plan:"plan '@cheapgpt/plan.json' ACTOR. Brief fields plus approach, optional suggestions string array, settled (required string array on each outcome). Dynamic and/or mechanical.",
      loop:['packet ROLE','build ROLE ACTOR evidence','run ID -- executable args','review-request [--diagnostic]','review ACTOR TOKEN "@cheapgpt/verdicts.json"','verify'],
      recovery:['report','audit','note reason','correct reason','replan reason','stop reason'],
      records:['hook-check --after ISO_TIMESTAMP','hook-check CODE','turn [exact text or stdin]','usage ROLE "@cheapgpt/usage.json"','accept "exact new user reply"']});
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

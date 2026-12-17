import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';

const installer = fileURLToPath(new URL('../install.mjs', import.meta.url));
for (const edition of ['codex', 'claude', 'fusion']) {
  test(edition + ' preserves user turns through the installed hook and audit', t => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-audit-'));
    t.after(() => fs.rmSync(cwd, {recursive:true,force:true}));
    const node = (args,input) => execFileSync(process.execPath,args,{cwd,input,encoding:'utf8'});
    const installation=node([installer,'install','--project',cwd,'--edition',edition,'--profile','cheap']);
    const hook = (edition === 'codex' ? '.codex' : '.claude') + '/hooks/cheapgpt-turn.mjs';
    const engine = '.cheapgpt/cheapgpt.mjs';
    const send = prompt => node([hook],JSON.stringify({cwd,hook_event_name:'UserPromptSubmit',prompt}));
    const check=installation.match(/cheapGPT check ([a-f0-9]{12})/);
    assert.ok(check,installation);
    assert.match(installation,/doctor: ok/);
    const verify=token=>JSON.parse(node([engine,'hook-check',token]));
    assert.equal(verify(check[1]).confirmed,false);
    node([engine,'turn',check[0]]);
    assert.equal(verify(check[1]).confirmed,false);
    assert.match(send(check[0]),/Hook confirmed/);
    assert.equal(verify(check[1]).confirmed,true);
    assert.equal(verify('000000000000').confirmed,false);
    const since=installation.match(/hook-check --after (\S+)/)[1];
    const resumed=()=>JSON.parse(node([engine,'hook-check','--after',since]));
    assert.equal(resumed().confirmed,false);
    send('[Image #1] reopened, continue');
    assert.equal(resumed().prompt,'[Image #1] reopened, continue');
    assert.equal(resumed().confirmed,true);
    assert.equal(JSON.parse(node([engine,'hook-check','--after',resumed().time])).confirmed,false);
    node([engine,'turn','reopened, continue']);
    assert.equal(resumed().confirmed,false);
    const first = 'Keep “one” intact.\nThen check "two".';
    send(first);
    node([engine,'init','DIRECT','audit','bounded']);
    assert.ok(JSON.parse(node([engine,'report'])).lastHook);
    const brief={goal:first,scope:'trial',source:'request',probe:[process.execPath,'--version'],
      assignments:[{role:'dynamic',brief:'Apply the change'}],
      outcomes:[{id:'one',input:'request',proof:'compare',kind:'DETERMINISTIC',integrated:true}]};
    node([engine,'brief','-'],JSON.stringify(brief));
    const packet=JSON.parse(node([engine,'packet','dynamic']));
    assert.equal(packet.card,fs.readFileSync(path.join(cwd,'.cheapgpt/cards/dynamic.md'),'utf8'));
    assert.equal(packet.brief,brief.assignments[0].brief);
    send('Change the scope.');
    node([engine,'stop','owner stopped']);
    const {record,events} = JSON.parse(node([engine,'audit']));
    assert.equal(record.request,first);
    assert.deepEqual(events.filter(e=>e.command==='turn').map(e=>e.prompt),[check[0],'[Image #1] reopened, continue','reopened, continue',first,'Change the scope.']);
    assert.equal(record.state,'STOPPED');
    node([installer,'doctor','--project',cwd]);
  });
}

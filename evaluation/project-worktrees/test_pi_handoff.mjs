import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkTarget, checkSource, checkLaunchArgs, prepare, relay, quote, relaunchCommand } from '../../skills/project-worktrees/pi/handoff.mjs';

test('validate actual Git registration, branch and linked root', t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pi-handoff-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
  git('init', '-qb', 'main');
  git('-c','user.name=test','-c','user.email=test@example.org','commit','--allow-empty','-qm','test');
  const target = join(dir, "spaces and 'quotes'");
  git('worktree','add','-qb','feature/test',target);
  assert.equal(checkTarget(dir, target, 'feature/test'), target);
  assert.throws(() => checkTarget(dir, target, 'main'));
  assert.throws(() => checkTarget(target, dir, 'main'));
  assert.throws(() => checkTarget(target, target, 'feature/test'));
  git('worktree','lock',target);
  assert.throws(() => checkTarget(dir, target, 'feature/test'));
});

test('shell words roundtrip without expansion; control characters refused', () => {
  const path = "/a b'c$(false);`whoami`!\\";
  assert.equal(execFileSync('bash', ['-c', `printf '%s' ${quote(path)}`], {encoding:'utf8'}), path);
  for (const bad of ['relative', '/embedded\nnewline', '/esc\x1b']) assert.throws(() => quote(bad));
});

const job = { pid: 200, shell: 100, terminal: 'original', session: '/s', pi:'/bin/pi', target:'/target' };
const shell = { shell_pid:100, foreground_process_group_id:100, foreground_processes:[{pid:100,name:'zsh'}] };
const pane = { terminal_id: 'original' };
const options = (override = {}) => ({ gone: () => true, pause: async () => {}, validate: () => {},
  read: k => k === 'get' ? pane : shell, send: () => assert.fail('no input expected'), ...override });

test('requires original Pi process, saved session and pane', () => {
  const source = { ...pane, agent:'pi', agent_session:{value:'/s'} };
  const i = { ...shell, foreground_process_group_id:200, foreground_processes:[{pid:200}] };
  checkSource(job, k => k === 'get' ? source : i);
  assert.throws(() => checkSource(job, k => k === 'get' ? source : shell));
  assert.throws(() => checkSource(job, k => k === 'get' ? {...source, agent_session:{value:'/other'}} : i));
  assert.throws(() => prepare({mode:'rpc'}, {}), /interactive/);
});
test('one fork only after original Pi exits; checks shell again after Git validation', async () => {
  let polls=0, reads=0; const sent=[];
  await relay(job, options({gone: () => ++polls === 3, read:k => { reads++; return k==='get'?pane:shell; }, send:c=>sent.push(c)}));
  assert.equal(polls,3); assert.equal(reads,4);
  assert.deepEqual(sent,["builtin cd -- '/target' && '/bin/pi' --fork '/s'"]);
});
test('only an agent handoff supplies one prompt; the resulting Pi launch allows a return', t => {
  const target = realpathSync(mkdtempSync(join(tmpdir(), "pi's checkout ")));
  t.after(() => rmSync(target, {recursive:true, force:true}));
  const pi = join(target, 'fake pi'), session = join(target, "parent's saved session");
  writeFileSync(pi, '#!/bin/sh\nprintf "%s\\0" "$PWD" "$@"\n', {mode:0o700});
  const launch = flags => {
    const command = relaunchCommand({target, pi, session, ...flags});
    const [cwd, ...args] = execFileSync('bash', ['-c', command], {encoding:'utf8'}).split('\0').slice(0,-1);
    assert.equal(cwd, target);
    checkLaunchArgs(args);
    return args;
  };
  const idle = ['--fork', session];
  assert.deepEqual(launch({}), idle); // Manual /handoff-worktree
  assert.deepEqual(launch({returning:true}), idle);
  assert.deepEqual(launch({returning:true, removal:{}, resumeAssignment:true}), idle);
  const args = launch({resumeAssignment:true});
  assert.deepEqual(args.slice(0,3), [...idle, '--']);
  assert.equal(args.length, 4);
  assert.match(args[3], /checkout root and branch.*continue the assigned task/i);
  for (const other of [[...idle, '--', 'some other prompt'], [...args, 'extra'],
    ['--session', session, '--', args[3]], ['--fork', 'relative', '--', args[3]],
    ['--no-tools', ...args], [...idle, args[3]]]) {
    assert.throws(() => checkLaunchArgs(other));
  }
});
test('refuses changed terminal, foreground job, shell or target; no timeout retry', async () => {
  for (const override of [
    {gone:()=>false}, {read:k=>k==='get'?{terminal_id:'new'}:shell},
    {read:k=>k==='get'?pane:{...shell,shell_pid:99}},
    {read:k=>k==='get'?pane:{...shell,foreground_processes:[{pid:333,name:'vim'}]}},
    {validate:()=>{throw Error('removed');}},
  ]) {
    let sends=0;
    await assert.rejects(relay(job, options({...override,send:()=>sends++})));
    assert.equal(sends,0);
  }
  let sends=0;
  await assert.rejects(relay(job, options({send:()=>{sends++; throw Error('ambiguous');}})));
  assert.equal(sends,1);
});

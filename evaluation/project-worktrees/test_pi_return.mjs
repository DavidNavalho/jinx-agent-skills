import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { returnPlan, checkTransfer, removeDeparted } from '../../skills/project-worktrees/pi/checkouts.mjs';
import { arrived } from '../../skills/project-worktrees/pi/handoff.mjs';

function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pi-return-')));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const primary = join(dir, 'not main'), source = join(dir, "pi's work"), branch = 'task/feature';
  const git = (...args) => execFileSync('git', ['-c','core.hooksPath=/dev/null','-c','user.name=test','-c','user.email=test@example.org',...args], {cwd:dir, stdio:'pipe', encoding:'utf8'});
  git('init','-qb','develop',primary);
  writeFileSync(join(primary,'.gitignore'),'ignored\n');
  git('-C',primary,'add','.gitignore');
  git('-C',primary,'commit','-qm','base');
  git('-C',primary,'worktree','add','-qb',branch,source);
  return {dir, primary, source, branch, git};
}

test('return uses registered primary (even detached); keep does not require a clean source', t => {
  const {primary, source, git} = fixture(t);
  git('-C',primary,'switch','--detach');
  writeFileSync(join(source,'ignored'),'local');
  const job = returnPlan(source);
  assert.equal(checkTransfer(job), primary);
  assert.throws(() => returnPlan(primary), /linked checkout/);
  assert.throws(() => removeDeparted(job, () => {}), /not requested/);
  assert.ok(existsSync(source));
});
test('only the authorized departed checkout is removed; both branches remain', t => {
  const {primary, source, branch, git} = fixture(t);
  const job = returnPlan(source, true);
  const sha = git('-C',source,'rev-parse','HEAD');
  assert.throws(() => removeDeparted(job, () => { throw Error('pane changed'); }), /pane changed/);
  assert.ok(existsSync(source));
  let verified = 0;
  removeDeparted(job, () => { verified++; });
  assert.equal(verified, 1);
  assert.equal(existsSync(source), false);
  assert.equal(git('-C',primary,'rev-parse',branch), sha);
  assert.equal(git('-C',primary,'branch','--show-current').trim(), 'develop');
});
for (const state of ['staged','unstaged','untracked','ignored','assume-unchanged','locked','detached','new commit','recreated','operation']) {
  test(`cleanup preserves ${state} source`, t => {
    const {source, primary, branch, git} = fixture(t);
    const job = returnPlan(source, true);
    switch (state) {
      case 'staged': case 'unstaged': case 'assume-unchanged':
        if (state === 'assume-unchanged') git('-C',source,'update-index','--assume-unchanged','.gitignore');
        writeFileSync(join(source,'.gitignore'),'local');
        if (state === 'staged') git('-C',source,'add','.gitignore');
        break;
      case 'locked': git('-C',primary,'worktree','lock',source); break;
      case 'detached': git('-C',source,'switch','--detach'); break;
      case 'new commit': git('-C',source,'commit','--allow-empty','-qm','moved'); break;
      case 'operation': writeFileSync(join(job.removal.admin,'MERGE_HEAD'), job.removal.head); break;
      case 'recreated':
        git('-C',primary,'worktree','remove',source);
        git('-C',primary,'worktree','add',source,branch); break;
      default: writeFileSync(join(source,state),'local');
    }
    assert.throws(() => removeDeparted(job, () => {}));
    assert.ok(existsSync(join(source,'.git')));
  });
}
test('arrival requires the same terminal/shell, foreground cwd and a saved fork of THIS conversation', t => {
  const {dir, primary} = fixture(t);
  const file = join(dir,'fork.jsonl'), job = {terminal:'pane-a', shell:200, target:primary, session:join(dir,'parent.jsonl')};
  const pane = {agent:'pi', terminal_id:'pane-a', foreground_cwd:primary, agent_session:{value:file}};
  const info = {shell_pid:200, foreground_process_group_id:201, foreground_processes:[{pid:201, cwd:primary}]};
  const read = k => k === 'get' ? pane : info;
  const header = {type:'session', cwd:primary, parentSession:job.session};
  writeFileSync(file, JSON.stringify({...header,parentSession:'/other'})+'\n');
  assert.equal(arrived(job,read),false);
  writeFileSync(file, JSON.stringify(header)+'\n');
  assert.equal(arrived(job,read),file);
  info.foreground_processes[0].cwd = dir;
  assert.equal(arrived(job,read),false);
  pane.terminal_id = 'replaced';
  assert.throws(() => arrived(job,read));
});

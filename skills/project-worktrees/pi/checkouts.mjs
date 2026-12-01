import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, sep } from 'node:path';

export function check(ok, why) { if (!ok) throw new Error(why); }
export function absolute(s) {
  check(typeof s === 'string' && isAbsolute(s) && !/[\x00-\x1f\x7f-\x9f]/u.test(s), 'Expected an absolute, single-line path');
  return s;
}
function git(dir, ...args) {
  const r = spawnSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-C', dir, ...args], {encoding:'utf8', timeout:10000});
  check(!r.error && r.status === 0 && !r.stderr, `Could not safely complete git ${args[0]}; inspect the checkout`);
  return r.stdout;
}
const root = dir => realpathSync(git(dir, 'rev-parse', '--show-toplevel').slice(0, -1));
const gitDir = (dir, flag) => realpathSync(git(dir, 'rev-parse', '--path-format=absolute', flag).slice(0, -1));
function entries(dir) {
  return git(dir, 'worktree', 'list', '--porcelain', '-z').split('\0\0').filter(Boolean).map(r => r.split('\0'));
}
const live = e => !e.some(f => /^(bare|locked|prunable)( |$)/.test(f));
function pathOf(e) {
  check(e?.[0]?.startsWith('worktree '), 'Missing checkout registration');
  return absolute(e[0].slice(9));
}
export function targetForBranch(cwd, branch) {
  const matches = entries(cwd).slice(1).filter(e => live(e) && e.includes(`branch refs/heads/${branch}`));
  check(matches.length === 1, 'Not a unique registered, unlocked linked checkout on the requested branch');
  return pathOf(matches[0]);
}
export function checkTarget(cwd, target, branch) {
  const dest = realpathSync(absolute(target));
  check(dest !== root(cwd), 'Already in this checkout');
  check(targetForBranch(cwd, branch) === dest && root(dest) === dest && git(dest, 'symbolic-ref', 'HEAD').trimEnd() === `refs/heads/${branch}`, 'Target checkout or branch changed');
  check(gitDir(cwd, '--git-common-dir') === gitDir(dest, '--git-common-dir'), 'Target repository changed');
  return dest;
}
function identity(path) {
  const s = statSync(path, {bigint:true});
  return `${s.dev}:${s.ino}:${s.birthtimeNs}`;
}
export function returnPlan(cwd, remove = false) {
  const source = absolute(root(cwd));
  const [primary, ...linked] = entries(source);
  const target = pathOf(primary);
  const entry = linked.find(e => pathOf(e) === source);
  check(entry && !entry.some(f => /^prunable( |$)/.test(f)), 'Return must start in a registered linked checkout');
  check(live(primary) && root(target) === target && gitDir(target, '--absolute-git-dir') === gitDir(source, '--git-common-dir'), 'Cannot verify primary checkout');
  const plan = {returning:true, cwd:source, target};
  if (!remove) return plan;
  const branch = entry.find(f => f.startsWith('branch refs/heads/'))?.slice(18);
  check(branch && live(entry), 'Cleanup requires an unlocked source on a named branch');
  const admin = gitDir(source, '--absolute-git-dir');
  check(admin !== gitDir(source, '--git-common-dir') && ![target, admin, ...linked.filter(e => e !== entry).map(pathOf)].some(p => p.startsWith(source + sep)), 'Unsafe nested checkout');
  check(checkTarget(target, source, branch) === source, 'Source registration changed');
  return {...plan, removal:{branch, head:git(source, 'rev-parse', 'HEAD').trimEnd(), admin, adminId:identity(admin), rootId:identity(source)}};
}
export function checkTransfer(job) {
  if (!job.returning) return checkTarget(job.cwd, job.target, job.branch);
  const now = returnPlan(job.cwd, Boolean(job.removal));
  check(now.cwd === job.cwd && now.target === job.target && JSON.stringify(now.removal) === JSON.stringify(job.removal), 'Return checkout changed');
  return now.target;
}
export function removeDeparted(job, verifyArrival) {
  check(job.returning && job.removal, 'Cleanup was not requested');
  checkTransfer(job);
  const {cwd, target, removal:{admin}} = job;
  check(!Object.keys(process.env).some(k => /^GIT_(DIR|COMMON_DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|CEILING_DIRECTORIES)$/.test(k)), 'Nonstandard Git environment; inspect manually');
  check(!['index.lock','MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','REBASE_HEAD','BISECT_START','sequencer','rebase-apply','rebase-merge'].some(f => existsSync(join(admin, f))), 'Git operation in progress');
  check(!git(cwd, 'ls-files', '-v', '-z').split('\0').some(s => s && !s.startsWith('H ')), 'Index has hidden or unmerged paths');
  check(!git(cwd, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored', '--ignore-submodules=none'), 'Source contains local changes, untracked or ignored files');
  checkTransfer(job);
  verifyArrival(); // Recheck the fork in the original pane immediately before deletion.
  git(target, 'worktree', 'remove', '--', cwd); // Never force, prune, merge, or delete a ref.
}

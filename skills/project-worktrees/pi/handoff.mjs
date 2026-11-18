import { execFileSync } from 'node:child_process';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { basename, delimiter, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// No shell for inspection. Don't print subprocess output (especially session metadata).
function run(bin, args) {
  return execFileSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 2500 });
}
export function check(ok, why) { if (!ok) throw new Error(why); }
export function absolute(s) {
  check(typeof s === 'string' && isAbsolute(s) && !/[\x00-\x1f\x7f-\x9f]/u.test(s), 'Expected an absolute, single-line path');
  return s;
}
export function quote(s) { return `'${absolute(s).replaceAll("'", "'\\''")}'`; }
export function executable(name) {
  for (const dir of process.env.PATH.split(delimiter).filter(isAbsolute)) {
    const file = join(dir, name);
    try { accessSync(file, constants.X_OK); if (statSync(file).isFile()) return absolute(file); } catch { /* next */ }
  }
  throw new Error(`Missing executable: ${name}`);
}
function linkedEntries(cwd) {
  return run('git', ['-C', cwd, 'worktree', 'list', '--porcelain', '-z']).split('\0\0').slice(1).map(r => r.split('\0'));
}
export function targetForBranch(cwd, branch) {
  const matches = linkedEntries(cwd).filter(e => e.includes(`branch refs/heads/${branch}`) && !e.some(f => /^(locked|prunable)( |$)/.test(f)));
  check(matches.length === 1 && matches[0][0].startsWith('worktree '), 'Not a unique registered, unlocked linked checkout on the requested branch');
  return matches[0][0].slice('worktree '.length);
}
export function checkTarget(cwd, target, branch) {
  const root = absolute(realpathSync(absolute(target)));
  const git = (dir, ...args) => run('git', ['-C', dir, ...args]);
  check(root !== realpathSync(git(cwd, 'rev-parse', '--show-toplevel').trimEnd()), 'Already in this checkout');
  check(targetForBranch(cwd, branch) === root, 'Registered branch points to a different checkout');
  check(realpathSync(git(root, 'rev-parse', '--show-toplevel').trimEnd()) === root && git(root, 'symbolic-ref', 'HEAD').trimEnd() === `refs/heads/${branch}`, 'Target checkout or branch changed');
  const common = dir => realpathSync(git(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir').trimEnd());
  check(common(cwd) === common(root), 'Target repository changed');
  return root;
}
export function paneReader(bin, pane) {
  return (command) => {
    const args = command === 'get' ? ['pane', 'get', pane] : ['pane', 'process-info', '--pane', pane];
    const result = JSON.parse(run(bin, args)).result;
    const record = command === 'get' ? result?.pane : result?.process_info;
    check(record?.pane_id === pane, 'Herdr caller pane changed');
    return record;
  };
}
export function checkSource(job, read) {
  const p = read('get'), i = read('process-info');
  check(p.terminal_id === job.terminal && p.agent === 'pi' && p.agent_session?.value === job.session &&
    i.shell_pid === job.shell && i.foreground_process_group_id === job.pid && i.foreground_processes?.some(f => f.pid === job.pid), 'Source is not this interactive Pi in its original shell pane');
}
export function prepare(ctx, { target, branch }) {
  check(ctx.mode === 'tui' && process.env.HERDR_ENV === '1' && process.platform !== 'win32', 'Needs interactive Pi in a local Unix Herdr pane');
  // Do not silently drop ad hoc restrictions, tool flags, or alternate configuration.
  const args = process.argv.slice(2);
  check(!args.length || (args.length === 1 && ['-c','--continue','-r','--resume'].includes(args[0])) || (args.length === 2 && ['--fork','--session'].includes(args[0])), 'Custom Pi launch flags: use an explicit manual handoff');
  const session = absolute(ctx.sessionManager.getSessionFile());
  check(statSync(session).isFile(), 'Needs a saved session');
  const pane = process.env.HERDR_PANE_ID, bin = absolute(process.env.HERDR_BIN_PATH);
  check(pane && process.env.HERDR_SOCKET_PATH, 'Missing Herdr caller identity');
  const read = paneReader(bin, pane);
  const job = { cwd: ctx.cwd, target: checkTarget(ctx.cwd, target, branch), branch, session, pane, bin,
    pi: executable('pi'), terminal: read('get').terminal_id, pid: process.pid, shell: process.ppid };
  check(job.terminal, 'Missing Herdr terminal identity');
  check(['zsh', 'bash'].includes(basename(run('ps', ['-p', String(job.shell), '-o', 'comm=']).trim()).replace(/^-/, '')), 'Expected Pi launched directly by an interactive zsh or bash shell');
  checkSource(job, read);
  return job;
}
export function relaunchCommand(job) {
  return `builtin cd -- ${quote(job.target)} && ${quote(job.pi)} --fork ${quote(job.session)}`;
}
export async function relay(job, { read = paneReader(job.bin, job.pane),
  gone = () => { try { process.kill(job.pid, 0); return false; } catch (e) { if (e.code === 'ESRCH') return true; throw e; } },
  pause = () => delay(200), send = command => run(job.bin, ['pane', 'run', job.pane, command]), validate = () => checkTarget(job.cwd, job.target, job.branch) } = {}) {
  for (let n = 0; n < 75; n++) {
    await pause();
    if (!gone()) continue;
    const ready = () => {
      const p = read('get'), i = read('process-info');
      check(p.terminal_id === job.terminal && i.shell_pid === job.shell, 'Pane or shell replaced');
      const fg = i.foreground_processes ?? [];
      check(!fg.some(f => f.pid !== job.shell && f.pid !== job.pid), 'Another foreground process took the pane');
      return !p.agent && i.foreground_process_group_id === job.shell && fg.length === 1 && fg[0].pid === job.shell && /^(zsh|bash)$/.test(basename(fg[0].name).replace(/^-/, ''));
    };
    if (!ready()) continue;
    validate();
    if (!ready()) throw new Error('Shell changed before launch');
    send(relaunchCommand(job)); // Single submission. A timeout is ambiguous: never retry.
    return;
  }
  throw new Error('Timed out waiting for original Pi to exit to its shell');
}

import { execFileSync } from 'node:child_process';
import { accessSync, closeSync, constants, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { absolute, check, checkTransfer } from './checkouts.mjs';
export { absolute, check, checkTarget, targetForBranch } from './checkouts.mjs';
import { basename, delimiter, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// No shell for inspection. Don't print subprocess output (especially session metadata).
function run(bin, args) {
  return execFileSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 2500 });
}
const resumePrompt = 'Verify that the checkout root and branch match the handoff. If they match, continue the assigned task here; otherwise stop. Do not create another checkout or hand off again.';
const shellWord = s => `'${s.replaceAll("'", "'\\''")}'`;
export function quote(s) { return shellWord(absolute(s)); }
export function executable(name) {
  for (const dir of process.env.PATH.split(delimiter).filter(isAbsolute)) {
    const file = join(dir, name);
    try { accessSync(file, constants.X_OK); if (statSync(file).isFile()) return absolute(file); } catch { /* next */ }
  }
  throw new Error(`Missing executable: ${name}`);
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
export function checkLaunchArgs(args) {
  // Admit our own prompted fork for a later return, not arbitrary prompts or tool flags.
  if (args.length === 4 && args[0] === '--fork' && args[2] === '--' && args[3] === resumePrompt) {
    absolute(args[1]);
    return;
  }
  check(!args.length || (args.length === 1 && ['-c','--continue','-r','--resume'].includes(args[0])) || (args.length === 2 && ['--fork','--session'].includes(args[0])), 'Custom Pi launch flags: use an explicit manual handoff');
}
export function prepare(ctx, plan) {
  check(ctx.mode === 'tui' && process.env.HERDR_ENV === '1' && process.platform !== 'win32', 'Needs interactive Pi in a local Unix Herdr pane');
  checkLaunchArgs(process.argv.slice(2));
  const session = absolute(ctx.sessionManager.getSessionFile());
  check(statSync(session).isFile(), 'Needs a saved session');
  const pane = process.env.HERDR_PANE_ID, bin = absolute(process.env.HERDR_BIN_PATH);
  check(pane && process.env.HERDR_SOCKET_PATH, 'Missing Herdr caller identity');
  const read = paneReader(bin, pane);
  const route = { cwd: ctx.cwd, ...plan };
  if (route.removal) check(![session, realpathSync(session)].some(p => p.startsWith(route.cwd + '/')), 'Saved session is inside source checkout');
  const job = { ...route, target: checkTransfer(route), session, pane, bin,
    pi: executable('pi'), terminal: read('get').terminal_id, pid: process.pid, shell: process.ppid };
  check(job.terminal, 'Missing Herdr terminal identity');
  check(['zsh', 'bash'].includes(basename(run('ps', ['-p', String(job.shell), '-o', 'comm=']).trim()).replace(/^-/, '')), 'Expected Pi launched directly by an interactive zsh or bash shell');
  checkSource(job, read);
  return job;
}
// Read only a bounded prefix for the session header. Never log transcript data.
function forkHeader(file) {
  check(statSync(absolute(file)).isFile(), 'Not a saved fork');
  const fd = openSync(file, 'r');
  try {
    const b = Buffer.alloc(16384);
    const n = readSync(fd, b, 0, b.length, 0), end = b.subarray(0, n).indexOf(10);
    check(end > 0, 'Missing fork header');
    try { return JSON.parse(b.toString('utf8', 0, end)); } catch { throw new Error('Invalid fork header'); }
  } finally { closeSync(fd); }
}
export function arrived(job, read) {
  const p = read('get'), i = read('process-info');
  check(p.terminal_id === job.terminal && i.shell_pid === job.shell, 'Original terminal or shell replaced');
  const file = p.agent_session?.value;
  if (p.agent !== 'pi' || p.foreground_cwd !== job.target || !file || file === job.session ||
    !i.foreground_processes?.some(f => f.pid !== job.shell && f.pid !== job.pid && f.pid === i.foreground_process_group_id && f.cwd === job.target)) return false;
  if (job.removal) check(![file, realpathSync(file)].some(p => p.startsWith(job.cwd + '/')), 'Fork is stored inside source checkout');
  const header = forkHeader(file);
  return header.type === 'session' && header.cwd === job.target && header.parentSession === job.session ? file : false;
}
export function relaunchCommand(job) {
  const command = `builtin cd -- ${quote(job.target)} && ${quote(job.pi)} --fork ${quote(job.session)}`;
  return !job.returning && job.resumeAssignment === true ? `${command} -- ${shellWord(resumePrompt)}` : command;
}
export async function relay(job, { read = paneReader(job.bin, job.pane),
  gone = () => { try { process.kill(job.pid, 0); return false; } catch (e) { if (e.code === 'ESRCH') return true; throw e; } },
  pause = () => delay(200), send = command => run(job.bin, ['pane', 'run', job.pane, command]), validate = () => checkTransfer(job) } = {}) {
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

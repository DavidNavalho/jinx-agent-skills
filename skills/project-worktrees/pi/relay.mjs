// Launched with a private IPC channel by index.ts, never by a Git or shell hook.
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { checkSource, checkTarget, paneReader, relay } from './handoff.mjs';

const deadline = setTimeout(() => process.exit(1), 10000);
process.once('disconnect', () => { if (!committed) process.exit(1); });
let committed = false;
try {
  const [job] = await once(process, 'message');
  checkTarget(job.cwd, job.target, job.branch);
  checkSource(job, paneReader(job.bin, job.pane));
  const decision = once(process, 'message');
  process.send('ready');
  if ((await decision)[0] !== 'quit') throw new Error('Cancelled');
  committed = true;
  clearTimeout(deadline);
  if (process.connected) process.disconnect();
  try {
    await relay(job);
    // Admission isn't launch confirmation. Observe, but never replay input. A
    // project-trust dialog may legitimately delay the new session report.
    const read = paneReader(job.bin, job.pane);
    let opened = false;
    for (let n = 0; n < 40; n++) {
      await delay(250);
      const pane = read('get');
      if (pane.terminal_id !== job.terminal) break;
      if (pane.agent === 'pi' && pane.foreground_cwd === job.target && pane.agent_session?.value && pane.agent_session.value !== job.session) { opened = true; break; }
    }
    if (!opened) throw new Error('New session not confirmed');
  } catch {
    // The original session remains resumable. Never send a fallback to a pane.
    execFileSync(job.bin, ['notification', 'show', 'Check Pi worktree handoff', '--body', 'Launch was not confirmed. Inspect the original pane for a trust prompt or shell; do not retry blindly.'], { stdio: 'ignore', timeout: 2000 });
    process.exitCode = 1;
  }
} catch {
  process.exitCode = 1;
} finally {
  clearTimeout(deadline);
  if (process.connected) process.disconnect();
}

// Launched with a private IPC channel by index.ts, never by a Git or shell hook.
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { arrived, checkSource, paneReader, relay } from './handoff.mjs';
import { check, checkTransfer, removeDeparted } from './checkouts.mjs';

function notify(job, title, body) {
  execFileSync(job.bin, ['notification', 'show', title, '--body', body], {stdio:'ignore', timeout:2000});
}

const deadline = setTimeout(() => process.exit(1), 10000);
process.once('disconnect', () => { if (!committed) process.exit(1); });
let committed = false;
try {
  const [job] = await once(process, 'message');
  checkTransfer(job);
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
    let opened;
    for (let n = 0; n < 40; n++) {
      await delay(250);
      opened = arrived(job, read);
      if (opened) break;
    }
    if (!opened) throw new Error('New session not confirmed');
    if (job.removal) {
      try {
        removeDeparted(job, () => check(arrived(job, read) === opened, 'Fork changed'));
      } catch (e) {
        notify(job, 'Returned to primary; check worktree cleanup', `${e.message}. Inspect git worktree list; no retry.`);
        process.exitCode = 1;
      }
      if (!process.exitCode) notify(job, 'Returned to primary', `Removed ${job.cwd}; kept branch ${job.removal.branch}.`);
    }
  } catch {
    // The original session remains resumable. Never send a fallback to a pane.
    notify(job, 'Check Pi worktree handoff', 'Inspect the original pane for a trust prompt or shell; do not retry blindly.');
    process.exitCode = 1;
  }
} catch {
  process.exitCode = 1;
} finally {
  clearTimeout(deadline);
  if (process.connected) process.disconnect();
}

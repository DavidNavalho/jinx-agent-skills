import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { check, prepare, targetForBranch } from './handoff.mjs';

type Job = ReturnType<typeof prepare>;

export default function (pi: ExtensionAPI) {
  if (process.env.HERDR_ENV !== '1' || process.platform === 'win32') return;
  let pending: Job | undefined;
  let child: ChildProcess | undefined;

  async function launch(job: Job, ctx: ExtensionContext) {
    const helper = fork(new URL('./relay.mjs', import.meta.url), [], {
      detached: true, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    child = helper;
    try {
      const signal = AbortSignal.timeout(8000);
      const ready = Promise.race([
        once(helper, 'message', { signal }),
        once(helper, 'exit', { signal }).then(() => { throw new Error('Relay preflight failed'); }),
      ]);
      helper.send(job);
      check((await ready)[0] === 'ready' && helper.connected, 'Relay not ready');
      check(ctx.isIdle() && !ctx.hasPendingMessages(), 'Session no longer idle');
      ctx.ui.notify(`Switching this pane to ${job.target}. Wait for Pi before typing.`, 'info');
      ctx.shutdown(); // Only session_shutdown(reason=quit) releases the relay.
    } catch (error) {
      if (helper.connected) helper.disconnect();
      child = undefined;
      throw error;
    }
  }

  pi.registerTool({
    name: 'handoff_worktree', label: 'Hand off this Pi session to its worktree',
    description: 'Fork the saved conversation into a verified linked checkout in this same Herdr pane after the current response. Only for this agent’s own assignment, not worktrees prepared for others.',
    promptGuidelines: ['After creating and verifying a worktree for your own assigned work, call handoff_worktree as your last tool call. Never call it when provisioning for someone else or when ownership is unclear.'],
    executionMode: 'sequential', exposure: 'model-only',
    parameters: Type.Object({ target: Type.String({ description: 'Absolute checkout root' }), branch: Type.String({ description: 'Exact short branch name' }) }),
    async execute(_id, args, signal, _update, ctx) {
      signal?.throwIfAborted();
      check(!pending && !child, 'A handoff is already pending');
      pending = prepare(ctx, args);
      return { content: [{ type: 'text', text: 'Handoff queued for the end of this response. Report the verified branch and next step, then stop. No more task work in the source session.' }], details: {} };
    },
  });
  pi.registerCommand('handoff-worktree', {
    description: 'Move this saved Pi conversation to a linked checkout: /handoff-worktree <branch>',
    async handler(args, ctx) {
      try {
        check(ctx.isIdle() && !pending && !child, 'Wait for the current turn to settle');
        const branch = args.trim();
        await launch(prepare(ctx, { target: targetForBranch(ctx.cwd, branch), branch }), ctx);
      } catch (error) { ctx.ui.notify(`Handoff stopped: ${String(error)}`, 'error'); }
    },
  });
  pi.on('input', () => { pending = undefined; });
  pi.on('turn_end', e => { if (e.outcome !== 'completed') pending = undefined; });
  pi.on('agent_settled', async (e, ctx) => {
    const job = pending;
    pending = undefined;
    if (!job || e.aborted || !ctx.isIdle() || ctx.hasPendingMessages()) return;
    try { await launch(job, ctx); }
    catch (error) { ctx.ui.notify(`Handoff stopped: ${String(error)}`, 'error'); }
  });
  pi.on('session_shutdown', async (e) => {
    pending = undefined;
    const helper = child;
    child = undefined;
    if (!helper?.connected) return;
    if (e.reason === 'quit') {
      await new Promise<void>((resolve, reject) => helper.send('quit', err => err ? reject(err) : resolve()));
    }
    if (helper.connected) helper.disconnect();
    helper.unref();
  });
}

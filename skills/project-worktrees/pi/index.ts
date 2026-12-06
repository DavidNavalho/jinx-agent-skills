import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { check, prepare, targetForBranch } from './handoff.mjs';

import { returnPlan } from './checkouts.mjs';

type Job = ReturnType<typeof prepare>;

export default function (pi: ExtensionAPI) {
  if (process.env.HERDR_ENV !== '1' || process.platform === 'win32') return;
  let pending: Job | undefined;
  let child: ChildProcess | undefined;

  async function launch(job: Job, ctx: ExtensionContext) {
    const helper = fork(new URL('./relay.mjs', import.meta.url), [], {
      cwd: job.target, detached: true, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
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
    description: 'Fork the saved conversation into a verified linked checkout in this same Herdr pane and resume the assigned work automatically after this response. Only for this agent’s own assignment, not worktrees prepared for others.',
    promptGuidelines: ['After creating and verifying a worktree for your own assigned work, call handoff_worktree as your last tool call. Never call it when provisioning for someone else or when ownership is unclear.'],
    executionMode: 'sequential', exposure: 'model-only',
    parameters: Type.Object({ target: Type.String({ description: 'Absolute checkout root' }), branch: Type.String({ description: 'Exact short branch name' }) }),
    async execute(_id, args, signal, _update, ctx) {
      signal?.throwIfAborted();
      check(!pending && !child, 'A handoff is already pending');
      pending = prepare(ctx, { target: args.target, branch: args.branch, resumeAssignment: true });
      return { content: [{ type: 'text', text: 'Handoff queued for the end of this response. Report the verified checkout and branch, and that work will resume there automatically. Then stop this turn.' }], details: {} };
    },
  });
  async function prepareReturn(ctx: ExtensionContext, remove: boolean) {
    const job = prepare(ctx, returnPlan(ctx.cwd, remove));
    if (remove) check(await ctx.ui.confirm('Remove this checkout after returning?',
      `${job.cwd}\nKeep branch ${job.removal.branch}. Confirm this checkout is yours and no other terminals, editors or services are using it.`), 'Return cancelled');
    return job;
  }
  pi.registerTool({
    name: 'return_worktree', label: 'Return this Pi session to the primary checkout',
    description: 'On explicit request, return from this assigned linked checkout to its registered primary checkout. Keep the worktree by default. Request removal only if the owner explicitly asked for cleanup.',
    promptGuidelines: ['Call return_worktree last when asked to return this session to the primary checkout. A push or merge is not a request for cleanup.'],
    executionMode: 'sequential', exposure: 'model-only',
    parameters: Type.Object({ remove: Type.Boolean({description:'False to keep the checkout; true requires separate cleanup authorization'}) }),
    async execute(_id, args, signal, _update, ctx) {
      signal?.throwIfAborted();
      check(!pending && !child, 'A handoff is already pending');
      const job = await prepareReturn(ctx, args.remove);
      signal?.throwIfAborted();
      pending = job;
      return {content:[{type:'text', text:`Return queued to ${job.target}. Report it as pending, not completed, then stop.`}], details:{}};
    },
  });
  pi.registerCommand('return-worktree', {
    description: 'Return to the primary checkout: /return-worktree [--remove]',
    async handler(args, ctx) {
      try {
        check(ctx.isIdle() && !pending && !child, 'Wait for the current turn to settle');
        const arg = args.trim();
        check(!arg || arg === '--remove', 'Usage: /return-worktree [--remove]');
        await launch(await prepareReturn(ctx, arg === '--remove'), ctx);
      } catch (error) { ctx.ui.notify(`Return stopped: ${String(error)}`, 'error'); }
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

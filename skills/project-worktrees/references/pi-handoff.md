# Continue this Pi assignment in its worktree

Pi records a session's cwd at creation. Running `cd` inside a tool call or changing a footer does not move the session. The optional companion closes the current interactive Pi gracefully, then **forks** its saved conversation from the target checkout in the **same Herdr pane**. The fork has a new session ID; the original remains resumable. Opening the fork is not a new model turn.

## Enable once

Requires local Unix Herdr (tested 0.9.5), its installed Pi integration reporting native session paths, Pi with `agent_settled` and `ctx.shutdown()` (tested 1.4.0), and a normal foreground Pi started directly from zsh or bash with job control. The existing Git/Worktrunk workflow is unchanged without it. No npm dependencies need installing. Review `pi/` before enabling: extensions run with your OS permissions.

Copy/update the skill as usual; the companion travels with it but is not automatically loaded. From the project checkout, register it with Pi, for example:

```sh
pi install --local "$PWD/.agents/skills/project-worktrees/pi"
```

Alternatively point that command at an absolute **stable** `skills/project-worktrees/pi` source directory. Pi references the directory in place. `/reload` or restart Pi. Project install changes `.pi/settings.json`, is subject to normal project trust, and needs to be available in each checkout where you want to *initiate* another handoff. Do not commit machine-specific paths. Do not edit Herdr's managed extension. To remove, use `pi remove --local <same-package-path>` and `/reload`.

## Use

Ask the agent to create a worktree **for its own task**. After checking the root and branch, the skill directs it to call `handoff_worktree({target, branch})`. Neither a Git hook nor the extension guesses ownership from other agents' branch activity. To use an already assigned checkout without a model call, run `/handoff-worktree feature/example` while idle.

The tool validates a saved session, the caller pane/process and a distinct, unlocked branch checkout registered in the same repository. The final assistant response lands before the relay starts. Cancellation, reload or session replacement doesn't transfer a pending request. When the relay is ready, Pi requests normal shutdown. Only a quit releases the relay. It waits for the old Pi PID to disappear and its original shell/terminal to return, rechecks Git, then submits a single quoted `cd … && pi --fork …` to the original pane ID. It does not send Ctrl+C, kill Pi, approve trust, or create/close panes. Keep the pane free of keyboard input or other automation during the transition: Herdr's process check and input submission are separate operations.

## If it stops

- Headless or ephemeral Pi, custom launch flags, unrecognized panes/shells and unverified worktrees are not supported. Custom flags are not silently dropped. Use a regular invocation or a manual fork preserving the options you need.
- If the pane shows project trust, review it yourself. A notification that launch wasn't confirmed isn't permission to start a second agent: inspect the pane first.
- At a shell prompt, run `cd <verified-target> && pi --fork <original-session-file-or-id>` manually. Quote paths as needed. If still in the old Pi, `/session` shows its file and ID. The relay does not retry ambiguous submissions and creates no persistent handoff request to replay on resume.
- In the new session, confirm `pwd -P` and `git branch --show-current`. Never fall back to writing in the primary checkout.

## Validation

From the skill source repository: `node --test evaluation/project-worktrees/test_pi_handoff.mjs`. Tests use disposable Git checkouts and controlled process states; no sessions are shut down. For a live smoke test use **only** a disposable Herdr session with its own home, a synthetic saved Pi conversation and a linked test checkout. Compare the new session's header (`cwd`, `parentSession`), final assistant message and Herdr pane ID/`foreground_cwd`; do not export a real transcript.

# Continue this Pi assignment in its worktree

Pi records a session's cwd at creation. Running `cd` inside a tool call or changing a footer does not move the session. The optional companion closes the current interactive Pi gracefully, then **forks** its saved conversation from the target checkout in the **same Herdr pane**. The fork has a new session ID; the original remains resumable.

## Enable once

Requires local Unix Herdr (tested 0.9.5), its installed Pi integration reporting native session paths, Pi with `agent_settled` and `ctx.shutdown()` (tested 1.4.0), and a normal foreground Pi started directly from zsh or bash with job control. The existing Git/Worktrunk workflow is unchanged without it. No npm dependencies need installing. Review `pi/` before enabling: extensions run with your OS permissions.

Copy/update the skill as usual; the companion travels with it but is not automatically loaded. From the project checkout, register it with Pi, for example:

```sh
pi install --local "$PWD/.agents/skills/project-worktrees/pi"
```

Alternatively point that command at an absolute **stable** `skills/project-worktrees/pi` source directory. Pi references the directory in place. `/reload` or restart Pi. Project install changes `.pi/settings.json`, is subject to normal project trust, and needs to be available in each checkout where you want to *initiate* another handoff. For a self-contained project, track both the copied skill and the package declaration `"../.agents/skills/project-worktrees/pi"` in `.pi/settings.json` (paths are relative to that file). Merge it with existing settings rather than replacing them. Future branches based on the installation then load the companion at either end; older branches do not retroactively acquire files. Do not commit machine-specific paths. Do not edit Herdr's managed extension. To remove, use `pi remove --local <same-package-path>` and `/reload`.

## Use

Ask the agent to create a worktree **for its own task**. After checking the root and branch, the skill directs it to call `handoff_worktree({target, branch})`. Neither a Git hook nor the extension guesses ownership from other agents' branch activity. The tool supplies one fixed initial message via `pi --fork <session> -- '<message>'`: verify the checkout and branch, then continue the assigned task. You don't need to type `continue`. To open an already assigned checkout **without** starting work, run `/handoff-worktree feature/example` while idle; this manual switch sends no initial message.

The tool validates a saved session, the caller pane/process and a distinct, unlocked branch checkout registered in the same repository. The final assistant response lands before the relay starts. Cancellation, reload or session replacement doesn't transfer a pending request. When the relay is ready, Pi requests normal shutdown. Only a quit releases the relay. It waits for the old Pi PID to disappear and its original shell/terminal to return, rechecks Git, then submits a single quoted `cd … && pi --fork …` to the original pane ID. It does not send Ctrl+C, kill Pi, approve trust, or create/close panes. Keep the pane free of keyboard input or other automation during the transition: Herdr's process check and input submission are separate operations.

## Return to the primary checkout

In the linked checkout use `/return-worktree` to return and **keep** the checkout, or `/return-worktree --remove` to request cleanup as well. In conversation, ask Pi to return, specifying separately if you want cleanup. The agent's `return_worktree` tool uses the same relay. No target path or `main` branch assumption is needed. The primary's branch and files remain as they were. The fork opens idle: send `continue` if you want another model turn.

Cleanup asks you to confirm exclusive ownership. Close other terminals, editors and services first: Git cannot establish that they are idle. Only after Herdr reports the new Pi in the original terminal and its saved fork header identifies the original conversation and target cwd does the relay recheck the departing checkout's registration, directory identities, branch and HEAD. It refuses detached, locked, changed, or locally dirty checkouts (including untracked/ignored files), and uses non-forced `git worktree remove` only on the captured source. The branch survives even when unmerged. If verification times out or cleanup is refused, inspect `git worktree list` and the Herdr notification; there is no deferred deletion or automatic retry.

## If it stops

- Headless or ephemeral Pi, custom launch flags, unrecognized panes/shells and unverified worktrees are not supported. Custom flags are not silently dropped. Use a regular invocation or a manual fork preserving the options you need.
- If the pane shows project trust, review it yourself. A notification that launch wasn't confirmed isn't permission to start a second agent: inspect the pane first.
- At a shell prompt, run `cd <verified-target> && pi --fork <original-session-file-or-id>` manually. Quote paths as needed. If still in the old Pi, `/session` shows its file and ID. The relay does not retry ambiguous submissions and creates no persistent handoff request to replay on resume.
- In the new session, confirm `pwd -P` and `git branch --show-current`. Never fall back to writing in the primary checkout.

## Validation

From the skill source repository: `node --test evaluation/project-worktrees/test_pi_*.mjs`. Tests use disposable Git checkouts and controlled process states; no sessions are shut down. For a live smoke test use **only** a disposable Herdr session with its own home, a synthetic saved Pi conversation and a linked test checkout. Compare the new session's header (`cwd`, `parentSession`), final assistant message and Herdr pane ID/`foreground_cwd`; do not export a real transcript. In the tool-initiated fork, check that work starts once without typing. A manual handoff and a return (including from that prompted fork) should open idle.

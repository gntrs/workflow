# cook, the longer forms

part of `cook`. the rules live in [SKILL.md](../SKILL.md). this file holds the commands, the reasons and the details each step points to.

## the cap

the commands behind step 0.5:

- total ram: `sysctl -n hw.memsize` on mac (bytes), `free -g` on linux, `(Get-CimInstance Win32_OperatingSystem).TotalVisibleMemorySize` on windows (kb).
- a local docker vm running: `docker info` answers, or your vm tool lists one as running.
- a ram watcher alert: an open alert from one, if you run one.
- free disk: `df -h /`, or `Get-PSDrive C` on windows. the stale worktrees are listed with branch and dirty state before you ask which go.
- the user may run several sessions at once. the cap is for the machine, not the session.

## the goal line

`/goal` is a Claude Code command that keeps the session working until the condition holds. the line cook prints is for the user to paste if the session stops short. either way the finish line goes into `## cooking` and is checked before stopping.

- the finish line as numbers: tests green with the count, build green, the sweep with 0 overflow and 0 targets under 44 px, the named bug reproduced then gone.
- never put commit, push, pr, merge or deploy in a goal: those need the user's yes, so a goal that names them loops on "waiting on you" and burns tokens.
- quick lane: no goal.
- the user already set a goal that needs their yes: say once which step only they can do, then answer each check in one line.

## the build lane, why it is shaped so

the build lane is where most work lands, so it is built for wall clock: the same outcome as a long run, without the machinery a long run needs.

- **one message.** never one agent, then a wait, then the next. nothing unknown: no explorer.
- **the plan in chat,** not a document. a builder on a piece the plan is unsure of waits for its cold read; the rest start with it.
- **one piece, no builder.** a second agent on a one file job is slower than doing it. the main thread does not build the pieces once two or more builders run, because the shared files and the wiring are its job.
- **effort.** a higher effort on every seat doubles the wait and changes nothing.
- **short reports.** a coordinator full of pasted reports gets slow and forgets the plan.
- **lanes that ask each other.** the asks file, the absolute path in every brief, the re-read before a report and the coordinator continuing the builder with the answer: `playbook` [briefs.md](../../playbook/references/briefs.md#when-a-lane-needs-another).

## pstack by name

pstack, when installed, is used by name for the one tool a job calls for: `tdd` on a bug that reproduces, `architect` when the shape crosses a module boundary or cannot be undone, `interrogate` on a contested diff. say in the lane line when a pstack tool is in play and why.

its full feature playbook loads poteto-mode (about 1,900 words) and the playbook first, then runs `architect` on the shape, a worktree per delegate, a build, verify and commit per unit, a rebase and its own pr flow, with `interrogate` on top when the design is contested. that weight is why a one feature task takes an hour, so the full playbooks stay out of the build lane and out of the deep lane's phase builders. without pstack nothing changes. before any pstack playbook that pushes, merges, opens a pr or writes a plan, read the overlay in RULES.md, "pstack runs under these rules".

## the review points, why

- the user never has to say "review it". the outcome reaches them with the `reviewed:` line on top.
- every reviewer gets the target, the user's words verbatim, the bar, and the line "predict the user's no". never your summary of the ask.
- the final review runs in the background. a thorough reviewer takes minutes, and the hand tests, the notes and the `/preship` draft do not depend on its findings. on the bench's away task in 1.4.0 the main thread sat about 80 seconds a run waiting on it in the foreground, inside the noise between runs, so a likely cost, not a proven one. when it lands, fix or argue each finding, then finish the draft.
- no wakeup timer as a fallback for your own subagent. the session hears when it ends. a headless run with a 20 minute timer sat idle until it fired, and its last message dropped the parked question.
- **the plan:** a wrong direction found after the build costs the whole build. minutes here.
- **each lane as it lands:** a pass frees the slot for the next lane. a pipeline, not a batch.
- **the whole:** the final cold read, then builders fix in parallel on their own files.

## the ending

- **a video.** a scroll story or a wheel or drag scene that goes out with the work (a pr, a launch post): `node ~/.claude/tools/record.mjs <url>` (`--shot` for a drag), frames pulled and looked at, the path in the /preship block.
- **the hand test port.** `lsof -iTCP:<port> -sTCP:LISTEN` before naming a localhost port.
- **the sweep.** `node ~/.claude/tools/probe-test.mjs <url> [paths]` at every target size, 1920 and 2560 wide included. it reports overflow, targets under 44 px, stranded controls and `off-center`.
- **the brand check.** `node ~/.claude/tools/brand-check.mjs <brand.md>` on the changed files when the project has a `brand.md`: at the root, in `.claude/`, or in the brain at `~/vault/projects/<repo>/brand.md`.
- **notes.** the brain's `~/vault/projects/<repo>/` if installed, else `.claude/`.
- **on the yes.** the chain is commit, push the feature branch, a pr only if they asked, a merge only if they named it and the checks are green. it stops at the first failure or the first thing not in the chain.

## short asks

| they say | do |
|---|---|
| "push it", "ship it", "merge it" | `/preship`, then wait for the yes |
| "all done?", "pushed?", "merged?" | `/status` |
| sql or a command for them to run | one paste, in a file, per `playbook` (`references/debugging.md`, "a command for the user to run") |
| "open the sql again" | reopen the newest file in that folder |
| "open it locally" | start the dev server bound to `127.0.0.1` (plus a private vpn address if the user works across machines), never `0.0.0.0`: a laptop on shared wifi serves the whole room. check the port owner, open the url |
| "preview link" | the branch preview url from `gh pr view` or the host, and say if it is behind a login |
| after a push they approved | any post push step the repo's `.claude/CLAUDE.md` names (a rebuild, a restart), from the pushed tree |
| "is this the best outcome" | `/review` |
| "hack it together", "quick prototype", a hackathon | `/bbq` |
| "build a palette", "what goes with this color" | `/palette` |
| "my wrapped", "my year with claude" | `/wrapped` |

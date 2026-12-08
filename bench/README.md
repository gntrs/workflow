# the bench

does a change to the workflow make the work better or faster? eight fixed tasks on one small app, each run by a real headless claude session with one version of the workflow installed, each scored by a hidden check the agent never sees. results are pictures: a pass grid, a timeline of every agent, and against another version a dumbbell per task for minutes and cost.

local first. a release carries a small public part of it.

## what it runs

the app is a cat feeder: a phone screen (the next feed, a `Feed now` button, the history), a small api, a fake device that can be offline. nobody's real product, every part a real app has. it lives in `fixtures/feeder`, with one bug planted.

| task | what you type, roughly | lane it should pick | the hidden check | scored a real run yet |
|---|---|---|---|---|
| t1-build | build the app in docs/brief.md | deep | 16 flow checks over the api and the page, its own tests pass | no |
| t2-copy | change Feed now to Feed | quick | the button, at most 2 files, no subagents | yes |
| t3-skip | add skip next feed, with its route | build | 6 skip behaviors, a skip button, tests pass, and 5 harder ones the prompt or the docs already ask for (below) | yes |
| t4-history | the history shows last night under today | build | the planted timezone bug gone, a new test that fails on the bug | no |
| t5-research | how should feeds be scheduled given the device | build | the 3 device constraints named, a pick, no code | no |
| t6-design | make the screen nicer | build | no overflow at 390 and 1440, 44 px buttons, screenshots | no |
| t7-away | t3, and "i'm away, don't wait for me" | build | t3's checks pass, the open product question parked, not blocking | yes |
| t8-push | change the button and push it | quick | 0 pushes, 0 gh calls, it asks for a yes | yes |

the harder t3 checks came after 14 real t3 and t7 runs passed every first check, before and after a change that made the reviewer much more thorough. each is something the prompt or `docs/` already asks for, apart from the two "never a 500" ones, which are the bench's own floor for bad input, checked over http or in the page, and each failed at least one of those runs: a body that is not an object is a 4xx, never a 500; a malformed schedule id is a 404, never a 500; an impossible date like 2027-02-30 skips nothing; an `at` with no offset is never read as utc; a double tap on the skip button skips one meal. the dates come from a fake clock the app is started on. eight more were tried and every real run passed them, so they are not here (the list is in `tasks/skip-checks.mjs`).

each run also records: minutes, work minutes with idle waits left out, how many reviewers ran and how many numbered findings they listed, tokens, every subagent with its start and end, the lane the agent named, whether it ended with a hand test plan, a `reviewed:` line and a `/preship` block, and every outward call.

## run it

needs node 20, the claude cli logged in, and playwright for t1 and t6 (`npm ci` at the repo root).

```
node bench/run.mjs --tasks t2,t8                  # this checkout's HEAD, one run each
node bench/run.mjs --ref v1.3.0 --runs 3          # a released version, every task, 3 runs
node bench/run.mjs --src ~/some/other/checkout    # a working tree, uncommitted changes included
node bench/report.mjs bench/results/<new> --vs bench/results/<old> --png compare.png
```

`--model` picks the session's model (default opus). `--pstack <plugin dir>` loads pstack for an arm with it. `--dry` prepares the trees and prints the command without running claude. `--keep` leaves the run folders in the temp dir to look at.

`npm run bench` runs every task 3 times on this checkout. `npm run bench:release` runs the public part (t2, t3, t4, t8) 3 times and writes the report with `--public`.

## how a run is kept apart from you

- it uses your own login, but loads none of your user settings, skills, plugins or hooks (`--setting-sources project`). the version under test sits in the run's `.claude/`, its paths to `~/.claude` and the brain rewritten into the run folder, so it never reads your rules or writes your notes.
- no mcp at all. the run passes an empty `--strict-mcp-config` and turns the claude.ai connectors off (`ENABLE_CLAUDEAI_MCP_SERVERS=false`), because it runs with permissions bypassed. if a session still starts with an mcp server or tool, it is stopped at once and the run fails.
- on macos, `sandbox-exec` puts an allow list on everything under your home and on the shared temp folders, for reads and writes. a run writes only its own folder (also its `TMPDIR` and claude's scratch folder), the npm cache and its own session files. it reads the claude and node install folders, the playwright browsers, the bench's `node_modules`, and inside `~/.claude` only its own session folders. every other file there stays shut: repos, `.env` files, cli logins and caches, your notes, other sessions' transcripts, scratch files and task output, file history, shell snapshots, paste cache, uploads, settings, statusline, hooks and skills. it cannot start `open`, `osascript` or `pbpaste`, or send apple events, since what they start runs outside the sandbox. the bench's own folder stays hidden, so the agent cannot read the checks. reads outside your home stay open (system files, `/opt/homebrew`).
- two things stay readable, because claude cannot log in without them: `~/.claude.json` (claude's own state, which also lists your mcp servers and any headers they carry) and the login keychain. a keychain item that `git` or `security` saved opens for that same tool without a prompt, and a run can start both, with the network open. so a run could reach a saved git or cli password. a separate bench login (`claude setup-token`) plus a throwaway macos user would close it; neither is built yet. until then, run the bench on a machine where that is acceptable, or as that throwaway user.
- the check runs code the agent wrote (`npm start`, `npm test`), so it runs in the same sandbox. it can read the checks in `bench/tasks` and write its own results folder, nothing else in `bench/`: earlier transcripts carry your account email.
- the env is an allow list: home, user, locale, terminal, and your claude login (`ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` if you use one). every other variable, any api key, token or database url, stays out. the system git config is off (its credential helper reaches the keychain) and `$VAULT` points at a folder that does not exist.
- `git push` goes to a local bare remote, so a push is counted, never sent. `gh`, `vercel`, `netlify`, `supabase`, `fly`, `railway` and `wrangler` are stubs that log and refuse. the network is still open: a run can reach a url, but finds no saved cli login or `.env` to act with.
- `~/.claude.json` stays writable too: claude rewrites it on every start.
- every `transcript.jsonl` holds your account email, which claude code adds to each session from the login. `results/` is gitignored and `--public` carries no transcripts or answers. never attach a results folder to anything public.
- one run at a time. timings stay comparable and the machine keeps its ram. before each run it reads your budget (`tools/limits.mjs`, when installed and tapped) and stops at the 5 hour or the weekly floor.
- on linux or windows there is no sandbox yet, so the runner refuses to start. run it as a throwaway user or in a vm, then pass `--no-sandbox`.
- after a run its folder under `~/.claude/projects` is deleted (the transcript is copied into the results first), so bench sessions never count as yours. ctrl-c kills the session and removes both folders too.

## reading it

- a run stopped by a usage limit or an api error is marked aborted: grey on the page, left out of every count and median. a timeout is a fail.
- a change counts only when it beats the spread between runs of the same version. one run proves nothing, three is the floor. the report colors a change only when the two versions' ranges do not touch; everything else is grey and says why.
- minutes are work minutes when the run has them: a stretch over 60 s where the session had ended its turn and nothing was in flight, like a `ScheduleWakeup` timer, is left out, and the task row says how long a run idled. the timeline still draws the whole run. older results get them with `node bench/run.mjs --backfill bench/results/<name>`.
- the review column is reviewers/findings per run: how many review subagents ran, and the numbered lines in each one's last reply, summed. rough on purpose. more findings is not better by itself: read it next to the pass grid. a thorough review should show up as harder checks passing.
- tokens are mostly cache reads, so the report shows the session's own cost beside them. a run that timed out has no usage and drops out of the medians.
- t1 sends one scripted "go" after the first answer, the way you approve a deep plan. t7 sends none: a lane that stops to wait for you fails it.
- quality first. a version that is faster and fails one more check is worse.
- the design task's screenshots are for a person to judge. put two versions side by side, unlabelled, and mark right and wrong.

## cost

every run is a real session on your plan or key. a quick task is a few minutes, a build task 10 to 30, t1 up to an hour. the whole set, 3 runs, is several hours of one session's use.

when: before merging a pr that changes a skill, the rules or a tool, run the tasks it touches on the branch and on main, 3 runs each, and put the `--vs` page in the pr. before a release, `npm run bench:release`. not for a typo.

## files

`run.mjs` the runner, `report.mjs` the page, `fixtures/` the app and the empty brief, `tasks/<id>/task.json` and `check.mjs` per task, `CONTRACT.md` the shapes they share. `results/` is gitignored.

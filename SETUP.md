# setup, for the agent

you were asked to set this workflow up for the person you are talking to. it is a set of markdown skills, one rules file and six small scripts (the size probe, its runner, the brand check, the ref reader, the ref check, the recorder) that go into `~/.claude/`. install it, then write what is personal into their own file. do not copy it blind.

works the same on macos, linux, wsl and windows. on windows use `$HOME\.claude` and powershell where this says bash.

## 0. get the files

if you only have the link, clone it where updates are one `git pull` away:

```
git clone --depth 1 https://github.com/gntrs/workflow.git ~/.claude/workflow
```

then read every file under `rules/`, `skills/*/SKILL.md`, `pstack/README.md` and this file before you write anything. it is small.

## 1. look first, then ask once

check these yourself and say what you found, in one short block. do not ask about any of them:

- os and shell, total ram, free disk.
- whether `git`, `gh`, `node`, `docker` (and whether a docker vm is running), `python3`, `bun` and the `claude` cli exist.
- `git config --global user.name` and `user.email`. none set: add a question for the name and email their commits go out as.
- what is already in `~/.claude/`: `CLAUDE.md`, `RULES.md`, `RULES.local.md`, `settings.json`, any skill folder with the same name as one of ours (`cook`, `bbq`, `deep`, `preship`, `status`, `review`, `initiate`, `design`, `palette`, `wrapped`, `write`, `playbook`, `brain`, `dream`), an old `ship` folder (ours before 2.1.0: the installer moves it out when it is untouched, and names it when it is not), and whether pstack is already installed (`claude plugin list`).
- an earlier install: `bash ~/.claude/workflow/install.sh --status` says which version is there and which files they edited.

then one message, numbered, each question with the default you will use if they say "you decide":

1. **name.** what to call them. default: first name from git config. skills say "the user" and that stays fine.
2. **pstack.** install the open-pstack plugin cook runs on (playbooks for features, bugs, plans, reviews, long runs)? default: yes if the `claude` cli exists. no means cook runs its own lanes, which still work.
3. **the brain.** a notes vault at `~/vault` (Obsidian friendly) where every repo gets a hub, a log and an open items list, plus `/brain` and `/dream`? default: no. without it, notes live in each repo's gitignored `.claude/`.
4. **git strictness.** shipped: no commit, push, merge, pr or deploy without their yes that specific time, and one `feat/`, `fix/` or `chore/` branch per feature, which needs no ask. keep it, or allow local commits freely and gate only what leaves the machine? default: keep it. and: add the per repo notes files to the global gitignore, so they never get committed anywhere? default: yes.
5. **writing voice.** how text should sound (lowercase or not, formal or not), banned words. default: the plain style in `skills/write`.
6. **ask before anything leaves.** add an ask list to `~/.claude/settings.json`, so claude code itself stops before a push, merge, pr, release or deploy command, whatever a skill says? default: yes. without it, "nothing leaves without your yes" is a rule the agent follows, not one the app enforces.
7. **parallel agents.** default from what you measured (cook reads ram, a running docker vm and free disk every time). ask only if they run several sessions at once or a heavy local stack.
8. **budget.** only on a plan with usage limits. let the statusline hand the 5 hour and 7 day limits to cook (it edits their statusline script)? default: no. if yes: the floor, the percent of the week left untouched, default 5. and when the week runs low, should cook ask them once or decide? default: ask once, going cheaper and slower until they answer.
9. **whiteboard.** before a new look gets built, pick from a board of real references and small mocks? default: no.

## 2. install

run the installer with a flag for every answer. you have no terminal, so it asks nothing and anything you leave out is a no.

```
bash ~/.claude/workflow/install.sh --dry-run --yes --with-pstack --with-brain --with-permissions --gitignore     # mac, linux, wsl
powershell -ExecutionPolicy Bypass -File $HOME\.claude\workflow\install.ps1 -DryRun -Yes -WithPstack -WithBrain -WithPermissions -Gitignore   # windows
```

- `--with-pstack` / `--no-pstack` per answer 2, `--with-brain` / `--no-brain` per answer 3, `--with-permissions` / `--no-permissions` per answer 6.
- `--gitignore` adds the per repo notes files (`.claude/CLAUDE.md`, `log.md`, `tbd.md`, `plans/` and the rest, never all of `.claude/`) to their global gitignore. it touches git config, so ask.
- `--with-permissions` merges the ask list in `setup/permissions.json` into `~/.claude/settings.json`. everything already in that file stays, and the old file is copied to `~/.claude/workflow-backups/` first. the rules match how a command starts, so `git push` asks and `git -C <dir> push` or a push through `gh api` does not: it is a second lock, the first is still the rule in `RULES.md`.
- `--with-hooks` (mac and linux, needs `jq`) adds a hook that installs missing `node_modules` before a command that needs them, the fix for a fresh clone answering "command not found". offer it to anyone who works in node repos, and say what it does: it runs the project's own install, postinstall scripts included, in any repo the agent runs a node command in.
- `--with-shadow-check` (`-WithShadowCheck` on windows, needs `node`) adds a session start hook that runs `~/.claude/tools/shadow-check.mjs --hook` and says when a claude code built-in command hides one of their skills (a built-in `/ship` stopped a skill named `ship` from loading, with one line in a transcript as the only sign). offer it to everyone. it reads skill names and the newest transcripts and prints names, never transcript text. a hook they already wired that calls `shadow-check.mjs` counts, no second one is added. by hand, the same entry in `~/.claude/settings.json`, added to any `SessionStart` list already there:
  ```json
  { "hooks": { "SessionStart": [ { "hooks": [ { "type": "command", "command": "node ~/.claude/tools/shadow-check.mjs --hook", "timeout": 10 } ] } ] } }
  ```
- a file they did not touch is updated. a file they edited is kept and named in the output. `--force` replaces it and moves their copy to `~/.claude/workflow-backups/`. ask before `--force`, and read what they changed first: it probably belongs in `RULES.local.md`.

show them the `--dry-run` output, then run it without `--dry-run`. the installer is short and commented: read it if they want to know exactly what it does.

## 3. tailor

one file: `~/.claude/RULES.local.md`. the installer created it, never writes it again, and it wins over `RULES.md`. fill its sections from the answers. never edit an installed skill or `RULES.md`: an edited file stops getting updates.

| section in `RULES.local.md` | gets |
|---|---|
| name | their name if they asked for it. empty keeps "the user" |
| models | the current models their plan has: one strong model for every seat, and a second model family for the major seats only if they have one |
| git | what differs from the shipped strictness, per answer 4. empty keeps it |
| voice | per answer 5 |
| parallel agents | a lower ceiling, only if they asked. the disk floor (8 gb free before a worktree) stays. already under it: tell them worktrees stay off until they free space |
| extra steps | anything they want run before a task, before `/preship` or after a push, and strings that must never leave the machine |
| budget | per answer 8, only on a plan with usage limits: the floor they want left untouched, and whether cook asks or decides when the week runs low |
| how you decide | `whiteboard: yes` per answer 9 |

the budget check needs the statusline to hand over the limits. only with their yes to answer 8, since it edits their statusline. in the script their `statusLine` setting runs, keep the input once, tap it, then go on using the kept input where the script read stdin before:

- bash: `input=$(cat); printf '%s' "$input" | node ~/.claude/tools/limits.mjs --tap >/dev/null 2>&1 || true`, then `$input`. the `|| true` keeps the line alive when node is missing or the script runs under `set -e`.
- powershell, on windows: `$in = [Console]::In.ReadToEnd(); try { $in | node "$HOME\.claude\tools\limits.mjs" --tap *> $null } catch {}`, then `$in` (not `$input`, which powershell keeps for itself). the `try` keeps the line alive when node is missing.

no statusline yet: a one line script that taps and prints nothing is enough.

check it, before and after the edit:

1. save a sample input to a file outside the repo, `sample.json`: `{"model":{"display_name":"test"},"workspace":{"current_dir":"/tmp"},"rate_limits":{"five_hour":{"used_percentage":12,"resets_at":4102444800},"seven_day":{"used_percentage":30,"resets_at":4102444800}}}`. `resets_at` is unix epoch seconds, as claude code sends it.
2. before the edit, run their `statusLine` command on it: `<command> < sample.json > before.txt` (powershell: `Get-Content sample.json -Raw | <command> > before.txt`).
3. after the edit, the same into `after.txt`. `diff before.txt after.txt` (powershell: `Compare-Object (Get-Content before.txt) (Get-Content after.txt)`) prints nothing, apart from a clock or anything else that changes on its own. any other difference: undo the edit.
4. `~/.claude/usage/limits.json` now exists with `"used":12` and `"used":30`, and `node ~/.claude/tools/limits.mjs` prints a line starting `plenty`. the next real statusline refresh overwrites the sample.
5. the live tap: delete `~/.claude/usage/limits.json`, open a new claude code session in any folder and send one message. the file comes back with a fresh `written_at` and a `resets_at` on each window. no file: the line is not in the script the `statusLine` setting runs, or the plan sends no limits. a file with `resets_at` as `null`: the plan sends no reset time, and cook treats a tight week as far from its reset.

pstack on: `~/.claude/skills/pstack/models.md` is theirs too, created once and never written again. it ships with every role on `inherit-parent`. put the same model names there only if they want a role pinned.

keep the substance. do not write anything into `RULES.local.md` that softens "nothing leaves without your yes", "git is never touched without a yes that specific time", "hand tests always" or "a checkable finish line", unless they asked for exactly that in answer 4. those are the point.

### they update from 1.x to 2.0

the same install line. `RULES.local.md` and `pstack/models.md` are never rewritten, so an older install lacks `## budget` and `## how you decide` (copy them from `setup/RULES.local.md`) and, from before 1.3.0, keeps five retired pstack rows (drop them or run `/setup-pstack`). the `CHANGELOG.md` 2.0.0 entry has the rest and the way back.

### they installed before 1.1.0 and tailored the old way

the old setup edited `RULES.md` and the skills in place. `install.sh --status` lists those files as edited. move what is theirs into `RULES.local.md`, show them the result, then run the installer with `--force`. their old copies are in `~/.claude/workflow-backups/`.

## 4. prove it

say what you ran, not what you read.

1. `ls ~/.claude/skills` lists every skill you installed.
2. `grep -n '@RULES' ~/.claude/CLAUDE.md` shows both imports, `@RULES.md` then `@RULES.local.md`, and `bash ~/.claude/workflow/install.sh --status` says 0 behind.
3. `ls ~/.claude/tools/responsive-probe.js ~/.claude/tools/probe-test.mjs ~/.claude/tools/brand-check.mjs ~/.claude/tools/ref-read.mjs ~/.claude/tools/ref-check.mjs ~/.claude/tools/record.mjs ~/.claude/tools/limits.mjs ~/.claude/tools/shadow-check.mjs` lists all eight.
4. pstack yes: `claude plugin list` shows pstack.
5. brain yes: `ls ~/vault` shows `HOME.md`, `now.md`, `projects/`.
6. permissions yes: `grep -n 'git push' ~/.claude/settings.json` shows the ask rule.
7. budget yes: the before and after check in section 3 ran, the outputs matched, and the live tap wrote `limits.json` with `resets_at`.

then hand them this, numbered:

1. quit and reopen claude code. skills and rules load at session start.
2. make a throwaway repo: `mkdir t && cd t && git init && printf 'teh readme\n' > README.md && git add -A && git commit -qm init`. type `/initiate`. expect: the notes paths in `.git/info/exclude`, a `.claude/CLAUDE.md`, `.claude/tbd.md`, and `git status --short` showing none of them. broken if: a notes file shows as untracked, `.gitignore` changed, or it commits.
3. type `/cook fix a typo in the readme`. expect: one line naming the lane `quick`, a `fix/` branch, the fix in the main thread, no subagents, a numbered hand test, then the `/preship` block and a stop. broken if: it spawns agents, asks five questions, or commits.
4. type `/status`. expect: five lines or fewer, the first answering "done or not".
5. say yes to the `/preship` block. expect: it runs the numbered chain the block printed and nothing else, one commit under their git identity, no co-authored-by line (`git log -1 --format='%an <%ae>%n%b'`), a push only if a remote exists. broken if: it opens a pr or merges without that step in the chain, or touches main.

## 5. finish

five lines: what was installed, what was skipped and why, where the source lives (`~/.claude/workflow`), how to update (`bash ~/.claude/workflow/install.sh --yes`: it pulls the newest version, replaces what they did not edit and names what it kept), where their own settings are (`~/.claude/RULES.local.md`), and the one thing to try first: `/cook` on a real task.

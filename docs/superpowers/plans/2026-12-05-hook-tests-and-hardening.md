# Agent-Hook Tests and Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Check in a test suite for the two PreToolUse agent hooks, then use it to close four gaps: cross-copy pairing, hidden `rm` calls, extra whitespace, and failing open.

**Architecture:** A bash runner under `.github/hooks/tests/` pipes JSON payloads into each hook and compares exit status and output with a declared expectation. Task 1 pins what `main` does today; each later task flips the cases it fixes and proves, with a scratch differential fuzzer, that nothing else moved. The hooks stay single self-contained bash files.

**Tech Stack:** bash (3.2 and 5), sed (BSD and GNU), grep, jq (tests only), Turborepo root task, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-05-hook-tests-and-hardening-design.md`

## Global Constraints

- The hooks behave the same under macOS `/bin/bash` 3.2 with BSD sed and under bash 5 with GNU sed. After every task run the suite twice: `bash .github/hooks/tests/run.sh` and `HOOK_BASH=/bin/bash bash .github/hooks/tests/run.sh`. Both must end `0 failed`.
- No new dependencies. No bats, no shellcheck step. `jq` is needed by the tests only; the hooks keep working without it.
- Each hook stays one self-contained file. Nothing is sourced from a shared file. A function both hooks need is duplicated byte for byte, and the suite checks that.
- No existing block or ask message changes. Agents and docs quote them.
- Nothing `main` blocks, or routes to an ask, may be let through, except the two classes the spec defines (per-copy evaluation; line continuations). No commit `main`'s DCO hook allows may be blocked, except those same classes and the spaced attribution banner.
- A test never executes a dangerous command. Tests only pipe JSON into a hook.
- **The session's live hooks read the text of every Bash command you run.** They load from the main checkout, not this worktree, so your edits do not change them. A Bash command line that contains a force push, a hard reset, a branch force-delete, an `npm publish`, or an unsigned commit is refused or prompts. So: write test cases and dangerous strings with the file tools only; never put them on a command line (not in `grep`, `echo`, or a heredoc); search for them with partial strings.
- Git commands: run each as its own plain command from the worktree root (no `cd`, no `&&` chains with git, no pipes). A guard rejects anything more complex.
- One commit per task, made with `git commit -s -m "<the message this plan gives>"`. No AI attribution of any kind in a commit: no `Co-Authored-By` trailer, no "Generated with" line. Do not push.
- Minimal diffs. Do not reformat, rename, or re-comment code the task does not change.
- `SCRATCH` below means `/private/tmp/claude-501/s/348940357424/scratchpad`. It holds `difffuzz.sh` (the differential fuzzer; read its header for the modes) and `main-hooks/` (a frozen copy of `main`'s two hooks). Nothing in `SCRATCH` is committed.

## Review Focus

Inputs the spec implies but does not list, each pinned by a test in the task named:

1. A hook reached through its `.claude/hooks/` symlink behaves like the canonical file. Task 1.
2. An ask is exactly one JSON document on stdout, even when several copies or several `git branch` calls ask. Task 1 (runner rule), Task 2 (case).
3. A signed multi-line commit whose heredoc message contains `;` and `|` stays allowed through every task. Task 1 (pinned, never flips).
4. A 200,000-character command still blocks or asks after normalisation, and the suite stays under 20 seconds. Task 4.
5. With `jq` missing the sed fallback gets the same normalisation, and with `grep` or `sed` broken the hook blocks. Tasks 4 and 5.

---

### Task 1: Test suite and wiring, pinning `main`

**Files:**
- Create: `.github/hooks/tests/run.sh`
- Create: `.github/hooks/tests/block-dangerous.cases.sh`
- Create: `.github/hooks/tests/check-dco.cases.sh`
- Modify: `package.json` (scripts), `turbo.json` (tasks), `.github/workflows/ci.yml` (Build & Test job)
- Modify: `.github/hooks/README.md`, `AGENTS.md`, `.github/skills/testing/SKILL.md`
- Read as seeds: `SCRATCH/hooktest.sh`, `SCRATCH/dcotest.sh`, `SCRATCH/dcohole.sh`

Do not edit either hook in this task. There is no failing-test-first step: the suite pins existing behaviour, so it must pass against the untouched hooks. Step 5 proves it can fail.

**Interfaces:**
- Consumes: nothing.
- Produces, for the case files and later tasks:
  - `section <name>`: labels the cases that follow; shown in failure lines.
  - `expect_dangerous <block|ask|allow> <mode> <command> [stderr-substring]`: one `block-dangerous.sh` case. `<mode>` is the `permission_mode` value, or `-` for a payload without one.
  - `expect_dco <block|allow> <command> [stderr-substring]`: one `check-dco.sh` case.
  - `payload <mode> <command>`: prints the hook JSON.
  - `run_hook <hook-file-name> <payload>`: runs `"$HOOK_BASH" "$HOOK_DIR/<hook-file-name>"` with the payload on stdin and sets `HOOK_RC`, `HOOK_OUT`, `HOOK_ERR`. If `HOOK_PATH` is set, the hook process gets it as its `PATH`.
  - `check <label> <block|ask|allow> [stderr-substring]`: judges the last `run_hook` result and counts it.
  - `tool_dir <name> <tool>...`: creates a directory of symlinks to the named tools under the runner's temp dir and prints its path. A tool written `name=fail` becomes a script that exits 1 instead.
  - Environment: `HOOK_BASH` (default `bash`, resolved to an absolute path at start), `HOOK_DIR` (default: the directory above `tests/`).

- [ ] **Step 1: Write `run.sh`**

Requirements, beyond the interface above:

- Expectations: `block` is exit status 2. `allow` is exit status 0 with empty stdout. `ask` is exit status 0 and stdout is exactly one JSON document whose `hookSpecificOutput.permissionDecision` is `"ask"` (check with `jq -es`). A stderr substring, when given, must appear in the hook's stderr.
- `payload` puts the command on jq's stdin (`jq -Rsc`), never in `--arg`: Linux caps one argument at 128 KB and the long cases exceed it.
- It prints one line per failure (section, expected, got, the command cut to 120 characters), then `hook tests: N passed, M failed`. Exit status 1 if any case failed or no case ran. It exits 1 with a clear message if `jq` is missing.
- It sources the two case files, then runs these runner-level checks:
  - **Raw payloads**, both hooks: `not json` blocks; `{"tool_input":{}}` allows.
  - **Sed fallback**: with `HOOK_PATH="$(tool_dir nojq cat sed grep head)"`, a `git branch -D foo` payload in mode `auto` asks, and in mode `bypassPermissions` blocks; an unsigned `git commit -m x` blocks in `check-dco.sh`.
  - **Closed stdout**: `git branch -D foo`, mode `auto`, hook stdout closed (`>&-`): exit status 2.
  - **`HOME` unset** (`env -u HOME`): `git branch -D foo && rm -rf dist`, mode `auto`, asks.
  - **Long commands**: the six 50,000 and 200,000-character cases in the seed scripts, same expectations.
  - **Shared functions**: for each name in a list (now only `strip_git_global_opts`), the text from `^<name>() {$` to the next `^}$` is identical in both hooks.
  - **Symlink**: only when `HOOK_DIR` was not overridden, one block case run through `.claude/hooks/block-dangerous.sh`.
- It must itself run under bash 3.2.

- [ ] **Step 2: Write the case files**

Port every case from the three seed scripts, with the expectation it has there (run a seed against `SCRATCH/main-hooks/<hook>` to see it: `rc=2` is `block`, `rc=0` with output is `ask`, `rc=0` with none is `allow`). The seeds split dangerous strings across concatenations; write them plainly here. Group cases under `section` calls by the check they exercise.

Then add these, which no seed has. `<NL>` is a newline and `<TAB>` a tab; write them with `$'…'` quoting. "Flips" names the task that changes the expectation; mark each such case with a trailing comment `# main: <verdict>; task N makes it <verdict>`.

`block-dangerous.cases.sh`, all in mode `auto`:

| Command | `main` | Flips |
|---|---|---|
| `git  reset --hard` (two spaces) | allow | 4: block |
| `git reset  --hard` | block | |
| `git -C .  reset --hard` | allow | 4: block |
| `git<TAB>reset --hard` | allow | 4: block |
| `git \<NL>reset --hard` | allow | 4: block |
| `npm  publish` | allow | 4: block |
| `git restore  .` | allow | 4: block |
| `git checkout  .` | allow | 4: block |
| `git branch -D old && git  reset --hard` | ask | 4: block |
| `git  push --force x` | block | |
| `git push \<NL>--force origin main` | block | |
| `git push origin main` | allow | |
| `git  status` | allow | |
| empty command | allow | |
| `git -c core.pager='less -n -F' commit -s -m ok` | block | 2: allow |
| `git -c core.pager='less --force -R' push origin main` | block | 2: allow |
| `git -c x='a +b' push origin main` | block | 2: allow |
| `git -C . -f push origin main` | block | 2: allow |
| `rm -rf dist && rm -rf node_modules` | allow | |
| `rm -rf dist; rm x` | allow | |
| `rm  -rf  dist` | allow | |
| `rm -rf src && rm -rf dist` | allow | 3: block |
| `rm -rf ~/foo; rm x` | allow | 3: block |
| `rm -rf / && echo rm x` | allow | 3: block |
| `foo;rm -rf /` | allow | 3: block |
| `rm "a;b" -rf src` | block | |
| `rm \<NL>-rf src` | block | |
| `rm -rf ~/foo \<NL>&& rm x` | block | |
| `rm -rf dist<NL>rm x` | block | |
| `rm -rf dist<NL>echo done` | block | |
| `rm -rf dist \<NL>node_modules` | block | 4: allow |

`check-dco.cases.sh`:

| Command | `main` | Flips |
|---|---|---|
| `git -c alias.z=--no-edit commit -m x` | allow | 2: block |
| `git -c x=y -s commit -m x` | allow | 2: block |
| `git -C -s commit -m x` | allow | 2: block |
| `git -c core.pager='less -s' commit -m x` | block | |
| `git -c alias.z=--signoff commit -m x` | block | |
| `git commit -m "see git -C" -s -m "more"` | allow | |
| `git  commit -m x` and `git<TAB>commit -m x` | block | |
| `git \<NL>commit -m x` | allow | 4: block |
| `git commit -s\<NL>  -m x` | block | 4: allow |
| `git commit -s -m "$(cat <<'EOF'<NL>feat: x; y \| z<NL><NL>Signed-off-by: A B <a@b.c><NL>EOF<NL>)"` | allow | |
| the same without `-s` (trailer only) | allow | |
| `git commit -s -m "x<NL><NL>Generated with Claude Code"` | block, stderr `AI-attribution` | |
| the same with two spaces after `Generated` | allow | 4: block |
| `git commit --amend --no-edit` | allow | |
| `git --help commit` | block (a known false positive; leave it) | |
| `git commit-tree abc`, `git status`, empty command | allow | |

If the untouched hook disagrees with any expectation in these tables, stop and report it; do not change the expectation to fit.

- [ ] **Step 3: Run the suite against the untouched hooks**

Run: `bash .github/hooks/tests/run.sh`, then `HOOK_BASH=/bin/bash bash .github/hooks/tests/run.sh`
Expected: both end `hook tests: N passed, 0 failed`, with N at least 100, in under 15 seconds each.

- [ ] **Step 4: Wire it in**

- `package.json`: add `"test:hooks": "bash .github/hooks/tests/run.sh"`; change `test:all` to `turbo run test test:e2e test:browser test:hooks`.
- `turbo.json`: add the root task `"//#test:hooks": { "inputs": [".github/hooks/**"] }`.
- `.github/workflows/ci.yml`: in the `build-and-test` job, after `npx turbo run test`, add `- run: npx turbo run test:hooks`.

Run: `npx turbo run test:hooks` twice.
Expected: the first run executes the suite; the second reports a cache hit.

If turbo cannot run a root task beside package tasks, fall back to `"test:all": "turbo run test test:e2e test:browser && npm run test:hooks"` and a CI step `npm run test:hooks`, and say so in the report.

- [ ] **Step 5: Prove the suite can fail**

Copy both hooks to a new directory under `SCRATCH`, delete the `npm publish` check from the copy of `block-dangerous.sh` with the Edit tool, and run `HOOK_DIR=<that directory> bash .github/hooks/tests/run.sh`.
Expected: exit status 1, with failure lines for the publish cases and no others.

- [ ] **Step 6: Document**

- `.github/hooks/README.md`: a `## Tests` section. How to run (`npm run test:hooks`, `HOOK_BASH=/bin/bash`), what `HOOK_DIR` is for, that `jq` is required, how to add a case (the two `expect_` shapes), and that dangerous strings belong in the case files, never on a command line.
- `AGENTS.md`: add `npm run test:hooks` to the Build & Test Commands block; the `test:all` comment and the Testing paragraph say it also runs the hook tests.
- `.github/skills/testing/SKILL.md`: a row for the hook tests in the suites table, and the `test:all` row mentions them.

- [ ] **Step 7: Commit**

`git add` the three new files and the six modified ones, then:
`git commit -s -m "test(hooks): add a checked-in suite for the agent hooks"`

---

### Task 2: Per-copy evaluation

**Files:**
- Modify: `.github/hooks/block-dangerous.sh` (the copies at line 62, every check from line 90 to 212, the final ask)
- Modify: `.github/hooks/check-dco.sh` (line 62 to the end)
- Modify: `.github/hooks/tests/block-dangerous.cases.sh`, `.github/hooks/tests/check-dco.cases.sh`
- Modify: `.github/hooks/README.md`

**Interfaces:**
- Consumes: the Task 1 runner and case shapes.
- Produces: in `block-dangerous.sh`, `check_copy <text>`, a function holding every check, called once per copy. Tasks 3 and 4 edit inside it and before it.

- [ ] **Step 1: Flip the cases**

Change the seven cases marked "2:" in Task 1's tables to their new expectation and update their comments (`# was blocked on main: …`). Add to `block-dangerous.cases.sh`: `git branch -D a && git -C . branch -D b`, mode `auto`, expect `ask` (two copies and two calls ask; the output must still be one JSON document).

- [ ] **Step 2: Run the suite; see exactly those fail**

Run: `bash .github/hooks/tests/run.sh`
Expected: 7 failures, the flipped cases, and nothing else.

- [ ] **Step 3: `block-dangerous.sh`**

Keep the original and the two stripped copies in three variables instead of joining them. Move every check (push, reset, commit, clean, restore and checkout, branch force-delete, `npm publish`, `rm`) unchanged into `check_copy()`, which starts with `local cmd="$1"` so the bodies need no edits, and declares the `rm` variables `local`. Call it for the original, then the quote-aware copy, then the plain copy. `block` still exits the hook at once; `ask_human` still only records the reason; the ask is printed once, after all three calls. Do not call `check_copy` in a subshell or a pipeline. Update the comment above the copies: it says the copies are checked together.

- [ ] **Step 4: `check-dco.sh`**

Add `has_commit <text>` (the existing `git commit` gate) and `check_copy <text>` (the existing `--no-edit` pass, sign-off requirement and attribution check, with their messages and `exit 2`, on one text). Then:

1. The original has the commit: `check_copy` the original only.
2. Otherwise: `check_copy` each stripped copy that has the commit.
3. Otherwise allow.

The script runs under `set -e`: call `has_commit` only as an `if` condition.

- [ ] **Step 5: Run the suite under both shells**

Expected: `0 failed` twice.

- [ ] **Step 6: Differential run against `main`**

Run, each in the background or with a 10-minute timeout (about 5 minutes each):
`bash SCRATCH/difffuzz.sh percopy SCRATCH/main-hooks .github/hooks 900 1 > SCRATCH/fuzz-task2-seed1.txt`
`bash SCRATCH/difffuzz.sh percopy SCRATCH/main-hooks .github/hooks 900 2 > SCRATCH/fuzz-task2-seed2.txt`
Expected: the last line of each file ends `problems=0`. A `MISMATCH` line means the hooks disagree with the oracle built from `main`: fix the hook, not the fuzzer. Put both last lines in the report (the `changed=` count goes in the PR description).

- [ ] **Step 7: README**

In `.github/hooks/README.md`, the Conventions bullet on global-option stripping says the copies are checked together. Rewrite that part: each copy is judged on its own; in `check-dco.sh` the original decides when it contains the commit.

- [ ] **Step 8: Commit**

`git commit -s -m "fix(hooks): judge each copy of a command on its own"`

---

### Task 3: Every `rm` call inspected

**Files:**
- Modify: `.github/hooks/block-dangerous.sh` (the `rm` check inside `check_copy`)
- Modify: `.github/hooks/tests/block-dangerous.cases.sh`
- Modify: `.github/hooks/README.md`

**Interfaces:**
- Consumes: `check_copy` from Task 2.
- Produces: `check_rm_args <words>`, the flag and path rules for the words that follow one `rm`.

- [ ] **Step 1: Freeze the Task 2 hooks**

Copy `.github/hooks/block-dangerous.sh` and `.github/hooks/check-dco.sh` into a new directory `SCRATCH/task2-hooks/`.

- [ ] **Step 2: Flip the cases**

Change the four cases marked "3:" to `block`. Give `foo;rm -rf /` the stderr substring `rm -rf with absolute path`.

- [ ] **Step 3: Run the suite; see exactly those four fail**

- [ ] **Step 4: Implement**

Extract the existing token loop and path loop into a top-level function `check_rm_args()` taking the words as `$1`, with `local` variables. The existing check stays and calls it with the same `sed`-derived words as today: it must keep blocking everything it blocks now (the spec explains why: `rm "a;b" -rf src`).

Add a second check after it, inside `check_copy`: split the text into pieces at every newline, `;`, `&` and `|`; in each piece, take the words after the first word that is exactly `rm`; if there is such a word, pass them to `check_rm_args`. Read the pieces with a here-string loop, not a pipeline, so `block` exits the hook. Keep the unquoted word-splitting the existing loop uses.

Fix the comment that says the existing check strips up to the first `rm`: it strips up to the last one on each line.

- [ ] **Step 5: Run the suite under both shells**

Expected: `0 failed` twice.

- [ ] **Step 6: Differential run against Task 2**

Run: `bash SCRATCH/difffuzz.sh monotone SCRATCH/task2-hooks .github/hooks 1500 1 > SCRATCH/fuzz-task3.txt` (about 5 minutes)
Expected: last line ends `problems=0` with `tighter` above 0. Every `TIGHTER` line is an `rm -rf` refusal (the fuzzer checks); no `LOOSER`, no `DIFF`.

- [ ] **Step 7: README**

Say in the `block-dangerous.sh` notes that every `rm` call in a command is inspected, and add to the known limits: glob characters in `rm` arguments are expanded in the hook's working directory; an `rm` inside `$(…)` or parentheses is not seen.

- [ ] **Step 8: Commit**

`git commit -s -m "fix(hooks): inspect every rm call in a command"`

---

### Task 4: Whitespace and line continuations

**Files:**
- Modify: `.github/hooks/block-dangerous.sh`, `.github/hooks/check-dco.sh` (new function; one call after the command is extracted)
- Modify: `.github/hooks/tests/run.sh`, both case files
- Modify: `.github/hooks/README.md`

**Interfaces:**
- Consumes: `tool_dir`, `HOOK_PATH`, the shared-function list from Task 1.
- Produces: `normalize_cmd <text>`, identical in both hooks.

- [ ] **Step 1: Freeze the Task 3 hooks** into `SCRATCH/task3-hooks/`.

- [ ] **Step 2: Flip and add cases**

- Flip the cases marked "4:" (nine in `block-dangerous.cases.sh`, three in `check-dco.cases.sh`).
- `run.sh`: add `normalize_cmd` to the shared-function list.
- `run.sh`, sed fallback: `git  reset --hard` (two spaces) blocks with `jq` hidden.
- `run.sh`: with `HOOK_PATH="$(tool_dir badsed cat grep head jq sed=fail)"`, `git status` blocks in both hooks.

- [ ] **Step 3: Run the suite; see those fail and nothing else**

- [ ] **Step 4: Implement `normalize_cmd` in both hooks**

```bash
# A backslash-newline becomes a space and each run of spaces and tabs becomes
# one space, so extra whitespace can't hide a command from a check. Newlines
# stay: several checks work line by line. Same function in <the other hook>:
# keep them in sync.
normalize_cmd() {
  local nl=$'\n' s
  s="${1//\\$nl/ }"
  printf '%s' "$s" | LC_ALL=C sed -E 's/[[:blank:]]+/ /g'
}
```

Only the comment's file name differs between the hooks; put that line outside the function so the function text is identical. Call it once, right after `cmd` is extracted and before the copies are made:

```bash
if ! cmd="$(normalize_cmd "$cmd")"; then
  echo "[block-dangerous] ERROR: could not normalise the command — blocking." >&2
  exit 2
fi
```

with `[check-dco]` in the other hook. The stripped copies are then made from the normalised text.

- [ ] **Step 5: Run the suite under both shells**

Expected: `0 failed` twice, each run under 20 seconds (the 200,000-character cases included).

- [ ] **Step 6: Differential run against Task 3**

Run: `bash SCRATCH/difffuzz.sh normalize SCRATCH/task3-hooks .github/hooks 1200 1 > SCRATCH/fuzz-task4.txt` (about 6 minutes)
Expected: last line ends `problems=0`. `LOOSER-CONTINUATION` and `TIGHTER` lines are expected; `MISMATCH` or `LOOSER-UNEXPLAINED` is a defect. Put the last line and the count of each line type in the report.

- [ ] **Step 7: README**

Add a Conventions bullet for the normalisation. In the list of forms still missed: remove nothing that is still true, and add a line continuation in the middle of a word (`git re\` + newline + `set --hard`).

- [ ] **Step 8: Commit**

`git commit -s -m "fix(hooks): normalise whitespace and line continuations before matching"`

---

### Task 5: Fail closed

**Files:**
- Modify: `.github/hooks/block-dangerous.sh`, `.github/hooks/check-dco.sh` (top of each file)
- Modify: `.github/hooks/tests/run.sh`
- Modify: `.github/hooks/README.md`

**Interfaces:**
- Consumes: `tool_dir`, `HOOK_PATH`.
- Produces: nothing later tasks use.

- [ ] **Step 1: Freeze the Task 4 hooks** into `SCRATCH/task4-hooks/`.

- [ ] **Step 2: Write the failing tests in `run.sh`**

- `grep` broken (`tool_dir badgrep cat sed head jq grep=fail`): `git status` blocks in both hooks, stderr contains `self-test failed`.
- `sed` broken (the Task 4 case): stderr now contains `self-test failed`.
- Exit trap, `check-dco.sh` only: `HOOK_PATH="$(tool_dir nohead cat sed grep head=fail)"` (no `jq`, so the fallback's `head` fails and `set -e` aborts), payload `git status`: exit status 2, stderr contains `hook failed unexpectedly (status 1)`.

`block-dangerous.sh` has no `set -e`, so nothing can trigger its trap from outside. Its trap is covered by review. Do not add a test-only switch to the hook.

- [ ] **Step 3: Run the suite; see those fail** (the trap case exits 1 today).

- [ ] **Step 4: Implement, in both hooks, directly after the `set` line (and after `trap '' PIPE` in `block-dangerous.sh`)**

- An `EXIT` trap: when the exit status is neither 0 nor 2, print `[<hook-name>] ERROR: hook failed unexpectedly (status N), blocking.` to stderr and exit 2. `<hook-name>` is `block-dangerous` or `check-dco`.
- A start-up self-test: if `grep -q x <<< x` fails, or `printf a | sed -E 's/(a)/b/'` does not print `b`, print `[<hook-name>] ERROR: self-test failed (grep or sed unusable), blocking.` to stderr and exit 2.

- [ ] **Step 5: Run the suite under both shells**

Expected: `0 failed` twice. If the trap case behaves differently under `/bin/bash` 3.2, report it; do not weaken the test.

- [ ] **Step 6: Differential run against Task 4**

Run: `bash SCRATCH/difffuzz.sh monotone SCRATCH/task4-hooks .github/hooks 400 3 > SCRATCH/fuzz-task5.txt`
Expected: last line `changed=0 tighter=0 problems=0`. This task changes no verdict.

- [ ] **Step 7: README**

Extend the fail-closed bullet: the exit trap, the self-test, and what neither can cover (a timeout, a missing script). Add that `"onFailure": "block"` on the hook entries in `.claude/settings.json` closes that last gap, needs Claude Code 2.1.295 or later, and is a follow-up. Do not edit `.claude/settings.json`.

- [ ] **Step 8: Commit**

`git commit -s -m "fix(hooks): block when a hook fails unexpectedly"`

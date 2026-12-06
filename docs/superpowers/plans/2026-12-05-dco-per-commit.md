# DCO Per-Commit Judging Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `.github/hooks/check-dco.sh` require a sign-off on every `git commit` in a command and stop excusing `--no-edit`.

**Architecture:** Inside `check_copy`, the judged copy is cut into pieces at each commit start, which is `git commit` at a line start or right after `;`, `&` or `|`. Every piece that contains a commit must carry its own sign-off. Which copy is judged, the continuation joins, and the AI-attribution check are unchanged.

**Tech Stack:** bash (3.2 and 5.x), grep and sed under `LC_ALL=C` (BSD and GNU), jq. The suite is the bash runner in `.github/hooks/tests/`.

**Spec:** `docs/superpowers/specs/2026-12-05-dco-per-commit-design.md`

## Global Constraints

- Runs under macOS `/bin/bash` 3.2 and bash 5.x, with BSD and GNU sed. No new external tool: only what the hook already uses (grep, sed, jq).
- Strictly tighter: no command the hook blocks today may become allowed.
- Every existing stderr line keeps its exact text. Exactly two lines are new:
  - `[check-dco] This command has several commits; each needs its own sign-off.`
  - `[check-dco] ERROR: could not split the command into commits — blocking.`
- `block-dangerous.sh` and the shared functions `normalize_cmd` and `strip_git_global_opts` do not change. The suite checks that they stay byte-identical.
- The live hooks from `main` read every Bash command line you run. Put any text that looks like an unsigned commit, or like a dangerous command, in files written with the editor tools, never on a command line.
- Commit with `git commit -s`. No AI-attribution trailers or banners. Stage explicit paths.
- Suite cases follow the existing conventions:
  - mark a verdict that changed from today with `# was allowed on main: <why>`
  - mark pinned limits with `# known false negative: <why>` or `# known false block: <why>`

## Review Focus

1. **Text that already contains the marker byte.** A signed commit whose message holds byte `0x01` must still be allowed, because the hook removes existing marker bytes before cutting. Pinned in Task 2.
2. **A long command with many commits.** 1,000 signed commits followed by one unsigned commit must block, and 1,000 signed commits must be allowed, each within about 2 s. Pinned in Task 2.
3. **A commit that follows a command that isn't a commit.** `git add -A && git commit -s -m x` must be allowed, because the leading piece has no commit and is ignored. Pinned in Task 2.
4. **Background and pipe separators.** `git commit -s -m a & git commit -m b` and the `|` form must block. Pinned in Task 2.
5. **A single unsigned commit.** `git commit -m x` must print only the two existing sign-off lines, not the new several-commits line. Pinned in Task 2.

---

### Task 1: `--no-edit` no longer excuses a commit

**Files:**
- Modify: `.github/hooks/check-dco.sh:132-135` (the `--no-edit` case in `check_copy`)
- Test: `.github/hooks/tests/check-dco.cases.sh` (lines 27 and 41)
- Modify: `.github/hooks/README.md:31`

**Interfaces:** none new.

- [ ] **Step 1: Change the cases first.** In `check-dco.cases.sh`:
  - Line 27 becomes `expect_dco block 'git commit --amend --no-edit' 'without DCO sign-off' # was allowed on main: --no-edit excused the commit`.
  - Add `expect_dco allow 'git commit --amend --no-edit -s'` after it.
  - Move line 41 out of "known false negatives" into the same group as `expect_dco block 'git commit -m x # --no-edit' 'without DCO sign-off' # was allowed on main: --no-edit anywhere skipped the check`.
- [ ] **Step 2: Run** `bash .github/hooks/tests/run.sh`. Expected: exactly the 2 changed block cases fail. The new allow case passes.
- [ ] **Step 3: Delete the `--no-edit` `case` block** and its comment in `check_copy`.
- [ ] **Step 4: Run** `bash .github/hooks/tests/run.sh` and `HOOK_BASH=/bin/bash bash .github/hooks/tests/run.sh`. Expected: `0 failed` in both.
- [ ] **Step 5: README.** Drop "and `--no-edit` anywhere skips the check" from line 31. Leave the rest of the line for Task 2.
- [ ] **Step 6: Commit.** Run `git add .github/hooks/check-dco.sh .github/hooks/tests/check-dco.cases.sh .github/hooks/README.md`, then `git commit -s -m "fix(hooks): --no-edit no longer excuses a commit from DCO sign-off"`.

### Task 2: Each commit needs its own sign-off

**Files:**
- Modify: `.github/hooks/check-dco.sh` (`check_copy`, plus new functions)
- Test: `.github/hooks/tests/check-dco.cases.sh`
- Modify: `.github/hooks/README.md:31`

**Interfaces:**
- Consumes: `has_commit <text>` (unchanged).
- Produces, all in `check-dco.sh`:
  - `COMMIT_MARK=$'\001'`, a global constant.
  - `mark_commits <text>`: prints `<text>` with every `COMMIT_MARK` byte removed first, then `COMMIT_MARK` inserted just before each commit start. A commit start matches the ERE `(^|[;&|])[[:blank:]]*git[[:blank:]]+commit([[:space:]]|$)`, applied per line. The marker goes after the `;`, `&` or `|` and before the blanks. Returns non-zero if sed fails.
  - `has_signoff <text>`: returns 0 when the existing sign-off-flag regex or the existing `Signed-off-by:` trailer regex matches. Both regexes move here unchanged from `check_copy`.

- [ ] **Step 1: Write the failing cases.** In `check-dco.cases.sh`, replace the "known false negatives" section with a section `"each commit needs its own sign-off"`. All blocks use substring `'without DCO sign-off'` unless noted.
  - Flip `git commit -s -m a && git commit -m b` to block, with `# was allowed on main: one -s signed every commit`.
  - Block:
    - `'git commit -m a; git commit -s -m b'`
    - `$'git commit -s -m a\ngit commit -m b'`
    - `'git commit -s -m a || git commit -m b'`
    - `'git commit -s -m a | git commit -m b'`
    - `'git commit -s -m a & git commit -m b'`
    - `'git commit -s -m a; git commit -s -m b; git commit -m c'`
    - `'git -C . commit -s -m a && git -C . commit -m b'`
    - `$'git commit -s -m a;\\\ngit commit -m b'`
  - Block with substring `'each needs its own sign-off'`: `'git commit -s -m a && git commit -m b'`.
  - Allow:
    - `'git commit -m "fix a; b" -s'`
    - `'git commit -s -m "say git commit twice"'`
    - `$'git commit -m "x\n\nSigned-off-by: A B <a@b.c>"'`
    - `'git add -A && git commit -s -m x'`
    - `'git commit -s -m a && git commit -s -m b'`
    - `'git commit -s -m a && git commit --signoff -m b'`
    - `$'git commit -m "a\001b" -s'`, which tests the marker byte
    - `$'git commit -s -m a && git commit -m "$(cat <<\'EOF\'\nb\n\nSigned-off-by: A B <a@b.c>\nEOF\n)"'`, where the second commit is signed by a heredoc trailer
  - Known limits:
    - `expect_dco block 'git commit -s -m "x; git commit later"' 'without DCO sign-off' # known false block: a commit start inside the message`
    - `expect_dco allow 'git commit -s -m a && time git commit -m b' # known false negative: a prefix word hides the second commit`
    - `expect_dco allow 'git commit -m a && grep -s x f' # known false negative: a later command's -s counts`
    - `expect_dco allow 'git commit -s -m a && git -C . commit -m b' # known false negative: the original decides, and git -C . commit is not a start there`
  - A single unsigned commit prints no several-commits line. Write the check inline:

    ```bash
    run_hook check-dco.sh "$(payload - 'git commit -m x')"
    case "$HOOK_ERR" in *"several commits"*) HOOK_RC=99 ;; esac
    check 'single unsigned commit: no several-commits line' block 'without DCO sign-off'
    ```

  - Long commands. Build with a loop, `s="$s git commit -s -m x;"` 1,000 times:
    - that string followed by ` git commit -m y` → block
    - the string alone → allow
- [ ] **Step 2: Run** `bash .github/hooks/tests/run.sh`. Expected: every new block case fails, because today it is allowed. That includes the 1,000-commit block and the known false block. Every allow case, the other known-limit pins and the single-commit check already pass.
- [ ] **Step 3: Add `mark_commits` and `has_signoff`, and rework `check_copy`.** The sign-off check becomes:
  1. `marked="$(mark_commits "$cmd")"`. On failure, print the split-failure line and `exit 2`.
  2. Split `marked` on `COMMIT_MARK` with parameter expansion. Count the pieces where `has_commit` is true, and note whether any of them fails `has_signoff`.
  3. If one fails, print the two existing sign-off lines. If the count is more than 1, also print the several-commits line. Then `exit 2`.

  The AI-attribution check stays after this, on the whole `$cmd`, unchanged. Remember the hook runs under `set -e`: call `has_commit` and `has_signoff` only in `if` or `||` contexts.
- [ ] **Step 4: Run both shells.** Run `bash .github/hooks/tests/run.sh` and `HOOK_BASH=/bin/bash bash .github/hooks/tests/run.sh`. Expected: `0 failed` in both. Time the two 1,000-commit cases by running the hook on each payload once under `time`. Each should take under 2 s.
- [ ] **Step 5: Differential check.**
  1. Before Step 3, copy `.github/hooks/*.sh` to `/private/tmp/claude-501/s/348940357424/scratchpad/pre-dco-hooks/`.
  2. Run `bash /private/tmp/claude-501/s/348940357424/scratchpad/difffuzz.sh monotone /private/tmp/claude-501/s/348940357424/scratchpad/pre-dco-hooks .github/hooks 500 7`.
  3. Expected: no `LOOSER` lines, and every `DIFF dco` line is `0->B` on a command with two or more commits.
  4. List each flagged line with a verdict.
  5. If the fuzzer file is gone, say so and skip this step.
- [ ] **Step 6: README.** Replace the line-31 known limit with three things:
  - one line stating the rule: each `git commit`, found at a line start or after `;`, `&` or `|`, needs its own `-s` or `Signed-off-by:` trailer, and `--no-edit` excuses nothing
  - one "Known limit:" line naming the false block and the three false negatives pinned above
  - a note that the AI-attribution check still scans the whole command
- [ ] **Step 7: Commit.** Run `git add .github/hooks/check-dco.sh .github/hooks/tests/check-dco.cases.sh .github/hooks/README.md`, then `git commit -s -m "fix(hooks): require a DCO sign-off on each commit in a command"`.

# Agent-hook tests and hardening: design

Date: 2026-12-05

## Intent

The two PreToolUse hooks, `.github/hooks/block-dangerous.sh` and
`.github/hooks/check-dco.sh`, are the only thing that stops an agent from
force-pushing, hard-resetting, or committing without a sign-off. PRs #165 and
#166 changed them substantially, and every review round found a real bug that
only hand-run scratch scripts could confirm. The hooks have no tests in the
repository and have never run in CI.

This work checks the tests in, then uses them to make the fixes that the
reviews of #166 left open, plus one hole found while designing it.

## Goals

1. A checked-in test suite for both hooks that runs locally and in CI.
2. Each copy of a command is judged on its own, so a subcommand found in one
   copy can't pair with a flag found in another.
3. Extra whitespace between words can't hide a command from a check.
4. Every `rm` in a command is inspected, not only the last one on a line.
5. A hook that fails unexpectedly blocks instead of allowing.

## Non-goals

- `"onFailure": "block"` in `.claude/settings.json`. It needs Claude Code
  2.1.295 or later and the maintainer runs 2.1.224, where an unknown field's
  effect is undocumented. It is a follow-up after the upgrade.
- Recognising git invoked by path (`/usr/bin/git push …`).
- Parsing shell quoting properly. The hooks stay regex-based.
- Tests for `validate-world.sh`.
- New tools: no bats, no shellcheck step.

## Anti-goals

- Any input that `main` blocks, or routes to an ask, and that this work lets
  through. Two classes are the only exceptions, each defined as an intended
  fix: one under "Per-copy evaluation", one under "Whitespace" (line
  continuations).
- Any commit that `main`'s DCO hook allows and this work blocks, other than
  the classes defined in those two sections.
- A test that executes a dangerous command. Tests only pipe JSON into a hook
  and read its exit status and output.
- A change to an existing block or ask message. Agents and docs quote them.

## Constraints

- The hooks must behave the same under macOS `/bin/bash` 3.2 with BSD sed and
  under bash 5 with GNU sed. CI (Ubuntu) covers the second; a developer on
  macOS covers the first.
- No new dependencies. `jq` is needed to run the tests (it builds the
  payloads) and is on `ubuntu-latest`; the hooks themselves keep working
  without it.
- Each hook stays one self-contained file. Nothing is sourced from a shared
  file: a hook reached through its `.claude/hooks/` symlink would not find it,
  and a hook that fails to start does not block.
- The session's live hooks read the text of every Bash command an agent runs.
  A command line that contains a dangerous string (a force push, a hard reset,
  a branch force-delete, an `npm publish`, an unsigned commit) is refused or
  prompts. So test cases live in files written with the file tools, and commit
  messages avoid those strings.
- One PR from the contributor's fork, one commit per task, each signed off.

## Approaches

Delivery was the open choice.

1. **One PR, one commit per task (chosen).** The work is small and the
   per-copy change wraps the same lines the whitespace fix touches, so
   separate PRs would only queue behind each other. One bot-review round, one
   merge.
2. A stack of three PRs on `origin`. Smaller diffs, but three review rounds
   and the bottom-up merge procedure for little gain at this size.
3. Three fork PRs in sequence. The cost of the stack plus a wait for each
   merge.

The maintainer chose option 1 and chose to leave `onFailure` out.

## Design

### 1. Tests

Files, all under `.github/hooks/tests/`:

- `run.sh`: the runner.
- `block-dangerous.cases.sh` and `check-dco.cases.sh`: the cases, one call per
  case, grouped under comments by the check they exercise.

A case names what it expects, the permission mode (for `block-dangerous.sh`
only), and the command. It may add a substring that the hook's stderr must
contain, to pin which check fired.

| Expectation | Passes when |
|---|---|
| `block` | exit status 2 |
| `ask` | exit status 0 and stdout is JSON whose `hookSpecificOutput.permissionDecision` is `"ask"` |
| `allow` | exit status 0 and stdout is empty |

The runner builds each payload with `jq` so any command text is valid JSON. It
prints one line per failure (case, expected, got), ends with a count, and exits
non-zero if any case failed. `HOOK_BASH` selects the bash that runs the hooks
(default `bash`), so a macOS developer can run `HOOK_BASH=/bin/bash`.

Beyond the per-command cases, the suite covers:

- **The sed fallback.** A small set of cases runs with `jq` hidden from the
  hook's `PATH`. Only commands without quotes or newlines: the fallback is
  best-effort by design.
- **Malformed payload.** Invalid JSON on stdin blocks.
- **Closed stdout** on an ask blocks.
- **`HOME` unset** does not crash `block-dangerous.sh`.
- **Long commands.** 50,000 and 200,000 characters of trailing comment still
  block or ask.
- **The shared function.** `strip_git_global_opts` is byte-identical in both
  hooks.

Seed the cases from the scratch scripts used for #165 and #166, which hold 68
cases plus the reviewers' failing inputs:

- `/private/tmp/claude-501/s/348940357424/scratchpad/hooktest.sh`
- `/private/tmp/claude-501/s/348940357424/scratchpad/dcotest.sh`
- `/private/tmp/claude-501/s/348940357424/scratchpad/dcohole.sh`

Those scripts split dangerous strings across concatenations only because they
were launched from command lines. The checked-in case files write commands
plainly.

Task 1 pins the hooks as they are on `main`. Several behaviours on `main`
are wrong and are fixed by later tasks; task 1 records them as they are, each
marked with a comment naming the task that flips it.

Wiring:

- Root `package.json`: `"test:hooks": "bash .github/hooks/tests/run.sh"`.
- `turbo.json`: a root task for `test:hooks` whose inputs are
  `.github/hooks/**`, so an unchanged run is a cache hit.
- `test:all` also runs `test:hooks`.
- CI: the Build & Test job runs it.

The suite takes about 4 seconds uncached.

### 2. Per-copy evaluation

Today each hook joins three copies of the command with newlines (the original,
a copy stripped with quote-aware words, a copy stripped with plain words) and
runs every check on the joined text. A subcommand matched in one copy can pair
with a flag matched in another.

Each hook instead runs its checks once per copy. A copy that fails on its own
blocks.

`block-dangerous.sh`: every existing check (push, reset, commit, clean,
restore and checkout, branch force-delete, `npm publish`, `rm`) moves into one
function that takes a single copy. `block` still exits at once. `ask_human`
still only records a reason, and the ask is printed after every copy has been
checked.

`check-dco.sh` treats the original as authoritative when it contains
`git commit` itself, and consults the stripped copies only when it doesn't:

1. The original contains `git commit`: run today's checks on the original
   alone (`--no-edit` passes; otherwise a sign-off flag or a `Signed-off-by:`
   trailer is required; a forbidden attribution trailer blocks).
2. Otherwise, for each stripped copy that contains `git commit`: run the same
   checks on that copy alone. Any copy that fails blocks.
3. No copy contains `git commit`: allow.

Stripping only deletes text, so when the original has the commit this gives
exactly `main`'s answer. A mispaired quote in a stripped copy therefore can't
block a signed commit such as `git commit -m "see git -C" -s -m "more"`.

The intended change is one class, in both hooks: **text that is part of a
git global option or its value (exactly what the stripping removes) no longer
pairs with a subcommand that only appears once that text is stripped.**
Examples:

| Command | `main` | After |
|---|---|---|
| `git -c core.pager='less -n -F' commit -s -m ok` | block (no-verify) | allow |
| `git -c core.pager='less --force -R' push origin main` | block (force) | allow |
| `git -c x='a +b' push origin main` | block (force refspec) | allow |
| `git -C . -f push origin main` | block (force) | allow (`-f` is not a push flag there) |
| `git -c alias.z=--no-edit commit -m x` | allow | block (no sign-off) |
| `git -c x=y -s commit -m x` | allow | block (no sign-off; `-s` is not a commit flag there) |

So `block-dangerous.sh` only loosens, and only for this class;
`check-dco.sh` only tightens, and only for this class.

Proof that nothing else changed: a differential run against `main`'s hooks
over random commands, done once and reported in the PR description. The
scratch fuzzer is
`/private/tmp/claude-501/s/348940357424/scratchpad/difffuzz.sh`, with `main`'s
hooks frozen beside it in `main-hooks/`. For this task it builds an exact
oracle out of `main`'s own hooks (each copy fed to them on its own, with the
original made unstrippable) and the new hooks must agree with it on every
command. Neither the fuzzer nor the frozen hooks are committed.

### 3. Every `rm` is inspected

On `main` the `rm` check drops everything up to the last `rm` on a line and
inspects only what follows. So these are allowed:

- `rm -rf src && rm -rf dist` (`dist` is a safe build directory)
- `rm -rf ~/foo; rm x`
- `rm -rf / && echo rm x`

`main`'s check stays as it is, and a second check is added beside it that
inspects every `rm` invocation: each line is split at `;`, `&` and `|`, and in
each piece the words after the first `rm` word are checked with the same flag
and path rules. The messages don't change.

The old check has to stay. A separator inside quotes over-splits, and that
can cut an `rm` off from its own flags: `rm "a;b" -rf src` is blocked on
`main`, and the per-invocation check alone would let it through. Keeping both
means this task can only add blocks. It also means `main`'s false positives in
multi-line commands stay (`rm -rf dist` on one line and `echo done` on the
next is still blocked); fixing those is not part of this work.

New blocks (all allowed on `main`): the three commands above, and
`foo;rm -rf /` (no space before `rm`). Still allowed:
`rm -rf dist && rm -rf node_modules`, `rm -rf dist; rm x`.

This comes before the whitespace task. Joining a line continuation turns a
two-line command into one line, and with the last-`rm` rule that would let
through a form `main` blocks.

### 4. Whitespace

Before the copies are made, the command is normalised:

1. A backslash followed by a newline becomes a space (a shell line
   continuation).
2. Each run of spaces and tabs becomes one space. Newlines stay, because the
   branch check works line by line.

The normalised text is the "original" copy; the stripped copies are made from
it. Squeezing can't hide a match: every pattern either allows any amount of
whitespace or needs exactly one space.

Whatever reads the text must read all of it. A reader that exits early can
make a match look like no match under `pipefail`, which is the bug #166 fixed.
If the normalising step itself fails, the hook blocks.

A continuation in the middle of a word (`git re\` + newline + `set --hard`)
is not handled: the shell joins the halves with nothing between them, and
this step puts a space there. Joining with a space is the choice that can't
hide a word boundary `main` already saw. It goes on the list of forms still
missed.

New blocks (all allowed on `main`):

- `git  reset --hard` (two spaces; `git reset  --hard` is already blocked)
- `git branch -D old && git  reset --hard` (an ask on `main`)
- `git -C .  reset --hard`
- `npm  publish`
- `git restore  .`
- the same with a tab in place of the extra space
- `git \` + newline + `reset --hard`
- in `check-dco.sh`: `git commit` reached through any of the above with no
  sign-off (already blocked for a double space; the continuation form is new)
- in `check-dco.sh`: an attribution banner written with extra spaces
  (`Generated  with Claude Code`)

Line continuations are the second class of intended change in the other
direction. `main` reads the backslash as a word and the two lines separately,
so it gets these wrong, and after this step they are allowed:

| Command | `main` | After |
|---|---|---|
| `rm -rf dist \` + newline + `node_modules` | block (the `\` is taken for a path) | allow |
| `git commit -s\` + newline + `  -m x` | block (`-s\` is not seen as a sign-off) | allow |

The class: **a command that `main` blocked only because a line-continuation
backslash was read as a word, or because the continued line was read on its
own.** The differential run for this task checks that every verdict that got
looser has a continuation in the command.

### 5. Fail closed

Without `onFailure`, Claude Code lets the tool call proceed when a hook exits
with anything other than 0 or 2. Two guards inside each hook:

- **Exit trap.** If the hook is about to exit with a status other than 0 or
  2, it prints `[<hook-name>] ERROR: hook failed unexpectedly (status N),
  blocking.` to stderr and exits 2.
- **Start-up self-test.** The hook checks once that a here-string match works
  (`grep` present, here-strings usable) and that `sed` substitutes. If either
  fails, it blocks. Without the `sed` check a missing or broken `sed` would
  silently turn the global-option stripping off.

Test the trap where a deterministic trigger exists without adding a test-only
switch to the hooks. `check-dco.sh` runs under `set -e`, so a stubbed tool on
its `PATH` can make it abort. If `block-dangerous.sh` has no such trigger, its
trap is covered by review.

A timeout or a missing script is outside what a hook can guard; that is what
`onFailure` is for.

### Documentation

- `.github/hooks/README.md`: how to run the tests and add a case; per-copy
  evaluation; the `rm` check covering every `rm`; whitespace normalisation;
  the two fail-closed guards; `onFailure` as a follow-up that needs 2.1.295 or later.
  The list of forms still missed loses the entries this work fixes.
- `AGENTS.md`: `npm run test:hooks` in the commands list, and the test-all
  sentence mentions the hook tests.
- `.github/skills/testing/SKILL.md`: a row for the hook tests.

No wiki, features-page or licenses-page change: this is internal tooling.

## Tasks, in order

1. Tests and wiring, pinning `main`'s behaviour.
2. Per-copy evaluation. Flips the cases in its table; the differential run
   happens here.
3. Every `rm` inspected. Flips its new-block cases.
4. Whitespace normalisation. Flips its new-block cases.
5. Fail-closed guards and documentation.

After each task the whole suite passes under both `bash` and `/bin/bash`.

## Left to the builder

- The exact call shape of a case and the runner's internals.
- Whether identical copies are de-duplicated before checking.
- How the turbo root task is declared, and whether `test:all` reaches it
  through turbo or through a chained npm script, if turbo can't run a root
  task alongside package tasks in one invocation.
- Which stubbed tool triggers the exit-trap test.

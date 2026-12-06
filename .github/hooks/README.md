# Agent Hooks

Tool-use hooks that enforce rules from [`AGENTS.md`](../../AGENTS.md) deterministically rather than relying on the agent reading and remembering them.

Canonical location: `.github/hooks/`. Per-agent symlinks (e.g. `.claude/hooks/`) point here so a single source of truth is shared across all agent integrations.

> Not to be confused with the **game-engine hooks** in [`packages/server/src/hooks.ts`](../../packages/server/src/hooks.ts), which are NPC/item/room event handlers.

## Hooks

| Script | Event | Matcher | Behavior |
|--------|-------|---------|----------|
| `check-dco.sh` | `PreToolUse` | `Bash` | Blocks `git commit` without `Signed-off-by:` and rejects AI-attribution trailers (`Co-Authored-By: Claude\|Copilot\|ChatGPT`, "Generated with Claude Code", etc.) |
| `block-dangerous.sh` | `PreToolUse` | `Bash` | Blocks `git push --force`, `git reset --hard`, `git commit --no-verify`, `git clean -f` (any `-f` bundle: `-f`, `-fd`, `-fx`, `-fdx`, …) / `--force`, `git restore .` / `git restore -- …`, `git checkout .` / `git checkout -- …`, `npm publish`, and `rm -rf` outside build directories. Returns `ask` for a branch force-delete (`git branch -D`, `-df`, `-d -f`, `--delete --force`, …) and for `rm -rf` of one plan's SDD scratch directory (`.superpowers/sdd/<plan>`, a relative path whose plan name is plain: letters, digits, `.`, `_` and `-`, not starting with `.`; a glob, `$`, nested path or anything else under `sdd/` blocks), which routes it to Claude Code's permission prompt (the human, in an interactive session); default and auto modes only, any other mode blocks |
| `validate-world.sh` | `PostToolUse` | `Write\|Edit` | When a file under `packages/server/world/**` or `packages/e2e/world/**` is touched, runs `vitest world-integrity.test.ts` and surfaces failures |

Wired up for Claude Code via [`.claude/settings.json`](../../.claude/settings.json), which references the canonical `.github/hooks/*.sh` paths.

## Conventions

- POSIX `bash`. The PreToolUse hooks (`check-dco.sh`, `block-dangerous.sh`) have no Node/Python deps; they use `grep`, `sed`, `head` and, in `block-dangerous.sh`'s `rm` check, `awk`.
- `validate-world.sh` (PostToolUse) additionally invokes `npx --no-install vitest` against `packages/server/tests/world-integrity.test.ts`, so it requires the workspace's installed dev deps.
- JSON parsing prefers `jq`. `check-dco.sh` and `block-dangerous.sh` fall back to a best-effort `sed` extractor when `jq` is unavailable. `validate-world.sh` falls back to `python3` first (almost always present on macOS/Linux) and then to `sed` as a last resort.
- Both PreToolUse hooks strip git's global options (`-C <dir>`, `-c key=value`, `--git-dir=…`, `--work-tree …`, `--no-pager`, …) from the command before matching, so `git -C <dir> push --force` is checked like `git push --force`. The original command is checked too, and each copy (the original and the two stripped ones) is judged on its own, so a flag in one copy never counts for a command in another and stripping can only add matches; in `check-dco.sh` the original alone decides when it contains the commit. Each hook carries its own copy of `strip_git_global_opts`; change both together. Regexes can't fully parse shell quoting, so a few forms are still missed: git invoked by path (`/usr/bin/git push …`), a global-option value with backslash-escaped quotes and spaces (`-c user.name=O\'Brien\ Smith`) or one that spans lines.
- Both PreToolUse hooks normalise the command once, right after reading it and before any check: a backslash-newline becomes a space (and, in a second pass, nothing; see below) and each run of spaces and tabs becomes one space, so `git  reset --hard` and a tab-separated form are checked like the single-spaced one. Newlines stay, since several checks work line by line. If the normalising `sed` fails, the hook blocks. Each hook carries its own copy of `normalize_cmd`; change both together.
- `block-dangerous.sh` inspects every `rm` call in a command, not just the last: it splits the command at each newline, `;`, `&` and `|` and judges the words after the first `rm` in each piece, and it also runs a quote-aware check (`rm_args_end`, which covers a quoted `;`, as in `rm "a;b" -rf src`). That check reads the command as bash would: quote state carries from line to line, and a `;`, `&`, `|` or newline ends a command unless it is quoted, escaped or in a redirect (`2>&1`, `&>`, `>|`). In each command with an `rm` word, which also counts `\rm`, `"rm"` and `/bin/rm`, it judges the words after the first one, so `rm -rf dist && ls` is not refused for `ls`, and each command's words are judged on their own. When the command can't be read that simply, it judges at least what `main` did, every line whole (from the first `rm` on a line, where `main` took the last) with flags shared across lines: a quote still open at the end, a space-separated `rm` inside quotes (`sh -c "x; rm -rf src"`), a heredoc `<<`, or any `$(`, `$[`, `${`, backtick, `(` or `{` outside single quotes. Known false block: such a command is refused for words after a separator too (`echo 'a⏎b'⏎rm -rf dist && ls`). This step uses `awk`; without it, any command with an `rm` blocks (`could not read the rm arguments`). The hook turns off pathname expansion, so a glob in an `rm` argument is judged as written; a path component that starts with `.` and a glob character (`.?`, `.*`, `.[.]`) is refused as parent traversal, since bash before 5.2 matches it against `..`. A path that passes is judged again with its quotes and backslashes removed, so `dist/.''./x` and `node_modules/\.?/x` are refused as parent traversal, and a path with `$`, a backtick or a brace is refused because the hook can't see what it expands to (`dist/.{.,x}` is `dist/..`). Known limit: an `rm` inside `$(…)` or parentheses is not seen.
- All three hooks **fail closed** on malformed JSON: a `jq` parse error exits `2` (PreToolUse) or `1` (PostToolUse) with an `ERROR` line on stderr rather than passing through with an empty payload.
- The two PreToolUse hooks also fail closed on their own failures. An `EXIT` trap turns any exit status other than `0` or `2` (a command killed by `set -e` in `check-dco.sh`, say) into `2` with `hook failed unexpectedly (status N), blocking.` on stderr, and a start-up self-test blocks with `self-test failed (grep or sed unusable), blocking.` when `grep` or `sed` does not work. Neither can cover a hook that never gets to run or never gets to finish: a timeout, or a missing script. For those, both entries in `.claude/settings.json` set `"onFailure": "block"`, which makes Claude Code block the call when the hook can't start, times out, exits with any status other than `0` or `2`, or prints output it can't parse. It needs Claude Code 2.1.295 or later; 2.1.224 was seen to ignore the key and let the call proceed, as before. The test suite checks that every PreToolUse entry sets it and points at an executable script.
- Fail-closed also covers input the hooks cannot judge. Without `jq`, a command the `sed` fallback cannot read blocks (`could not read the command from the payload`); a missing, `null` or non-string command, or one that is empty after normalisation, blocks (`no command in the hook payload`); and if stripping git's global options fails, because `sed` errors or the text is still changing after 64 passes, the hook blocks (`could not strip git global options`). Both hooks set `LC_ALL=C`, so an invalid UTF-8 byte cannot make `grep` or `sed` skip a line.
- Known limit: when a command has several violations and one shows only after git global options are stripped, the reported message may name a different violation than `main` did. The command is still blocked.
- `check-dco.sh` judges each commit on its own: the command is cut at each `git commit` that starts a line or follows `;`, `&` or `|`, and every piece holding a commit needs its own `-s` (or `--signoff`, or a short-flag bundle with `s`; a flag may end at `;`, `&` or `|`, as in `-s;`) or `Signed-off-by:` trailer. `--no-edit` excuses nothing; amend with `git commit --amend --no-edit -s`. The AI-attribution check still scans the whole command.
- Known limit: a signed commit is blocked when other text in the command, such as its own message, another command's argument or a heredoc body, holds `git commit` at a line start or after `;`, `&` or `|`; reword that text or run the commit as its own command. Still missed: a second commit that doesn't start right after a separator, such as one behind a prefix word or assignment (`time git commit`, `VAR=1 git commit`), or inside `( … )`, `{ … }` or `$( … )`, a `-s` that belongs to a later command in the same piece (`git commit -m a && grep -s x f`), and a commit written with git global options in a command that also has a plain one (`git commit -s -m a && git -C . commit -m b`).
- Known limit: `git` or `rm` inside `bash -c '…'`, `sh -c "…"`, `( … )` or `$( … )` is not seen (an `rm` the `rm` check reaches by judging every line whole is the exception). `/bin/rm`, `\rm` and `"rm"` are seen by the `rm -rf` check only.
- Known limit: `rm -r` without `-f` is allowed by design. A quoted flag (`"-rf"`) and GNU long-option prefixes (`--rec --forc`) are not recognised.
- Known limit: the working-tree discard checks cover only `restore .`, `restore --`, `checkout .` and `checkout --`. `git restore --source=HEAD .`, `git restore src/`, `git checkout HEAD -- f` and `git checkout -f` are not caught.
- Known limit: without `jq`, the fallback cuts a command at its first escaped quote and does not decode `\n`, so a multi-line command or one with a double quote may be checked only in part.
- A backslash-newline is judged both as a space and as nothing (bash deletes it, but `\\` + newline is an escaped backslash and a real line end), and a command is refused if either join is.
- Exit `0` to allow, exit `2` with stderr to **block** the tool call (Claude Code surfaces stderr to the agent).
- To have the human approve a call instead, exit `0` with `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"..."}}` on stdout. Emit it only after every block check has run, and only when `permission_mode` is `default` or `auto`, the modes where Claude Code documents that `ask` prompts; otherwise block.
- `exit 1` is "informational failure" — the call already happened (PostToolUse), the agent just sees the message.
- Scripts must be executable (`chmod +x`).

## Tests

`tests/run.sh` pipes JSON into the two PreToolUse hooks and checks the exit status, stdout and stderr; it never runs a command. It needs `jq` (the hooks themselves do not). The hooks run from a temporary directory holding fake `.superpowers/sdd/` plan directories, so a hook that expanded a glob in an `rm` argument would fail the glob cases.

```bash
npm run test:hooks                                    # or: bash .github/hooks/tests/run.sh
HOOK_BASH=/bin/bash bash .github/hooks/tests/run.sh   # run the hooks under another bash (macOS system bash is 3.2)
HOOK_DIR=/path/to/hooks bash .github/hooks/tests/run.sh  # test a different copy of the hooks
```

`HOOK_DIR` defaults to the directory above `tests/`. CI runs the suite on every PR, and the runner works under bash 3.2.

Cases live in `tests/block-dangerous.cases.sh` and `tests/check-dco.cases.sh`, grouped by `section`:

```bash
expect_dangerous <block|ask|allow> <permission_mode|-> <command> [stderr-substring]
expect_dco <block|allow> <command> [stderr-substring]
```

`block` is exit status 2, `allow` is exit 0 with no stdout, `ask` is exit 0 with one `permissionDecision: "ask"` JSON document. Use `-` as the mode for a payload with no `permission_mode`.

Dangerous strings belong in the case files, never on a command line: the live hooks read every Bash command an agent runs, so write case files with the editor tools and search them with partial strings.

## Adding a new hook

1. Drop a `*.sh` script in `.github/hooks/` and `chmod +x`.
2. Create a per-file symlink at `.claude/hooks/<script>.sh` pointing to `../../.github/hooks/<script>.sh` (matches the skill convention; see [`AGENTS.md` § Customization File Layout](../../AGENTS.md#customization-file-layout)).
3. Reference it from `.claude/settings.json` under the appropriate event using the canonical `.github/hooks/` path. A PreToolUse entry also sets `"onFailure": "block"`; the test suite fails without it.
4. Document it in the table above.
5. Update [`PROJECT_PLAN.md`](../../PROJECT_PLAN.md) "Agent Development Kit Adoption" section.

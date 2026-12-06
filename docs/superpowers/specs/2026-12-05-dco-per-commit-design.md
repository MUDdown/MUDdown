# DCO hook: judge each commit on its own

Date: 2026-12-05. Follows `2026-12-05-hook-tests-and-hardening-design.md` (#167).

## Why

`.github/hooks/check-dco.sh` looks for a sign-off, and for `--no-edit`,
anywhere in the command. Two misses are pinned in the suite as known false
negatives:

- `git commit -s -m a && git commit -m b` passes: one `-s` signs every commit.
- `git commit -m x # --no-edit` passes: `--no-edit` anywhere skips the check.

## Goals

- Each `git commit` in a command needs its own sign-off.
- `--no-edit` excuses nothing.
- The change only adds blocks. No command blocked today becomes allowed.

Non-goals: a shell parser; seeing commits inside `bash -c`, `( … )` or
`$( … )`; any change to `block-dangerous.sh`.

## Approaches

1. **Split where `git commit` starts a command (chosen).** Small, uses the
   grep and sed the hook already has, and can only tighten.
2. Split at every `git commit`. Blocks a signed commit whose message mentions
   `git commit` mid-sentence.
3. A quote-aware scan (quotes, `$( … )`, heredocs). Most accurate, but it is a
   small shell parser and a new tool dependency; each parser bug is a false
   block or a miss.

The maintainer chose 1, and chose to drop the `--no-edit` exemption entirely
rather than narrow it to real amends.

## Design

### `--no-edit`

Remove the `--no-edit` skip from `check_copy`. Every commit needs `-s`,
`--signoff`, a short-flag bundle with `s`, or a `Signed-off-by:` trailer.
`git commit --amend --no-edit -s` is the form to use; git adds the sign-off
only if it is missing, and `CONTRIBUTING.md` already documents it.

### Pieces

Inside `check_copy`, the copy being judged is cut into pieces. A new piece
starts at each **commit start**: `git commit` (same token rule as
`has_commit`) at the start of a line, or right after `;`, `&` or `|`, with
optional blanks before `git`. A piece runs from its start to the next start;
the text before the first start is a piece too.

Every piece for which `has_commit` is true must carry its own sign-off (the
existing flag and trailer regexes, applied to the piece). A piece without a
commit is ignored. If no commit start is found, the whole copy is one piece,
which is today's behaviour.

Because the pieces partition the copy and each commit-bearing piece needs a
sign-off, the result can only be stricter than judging the whole copy.

### What does not change

- Which copy is judged: the original alone when it has `git commit`,
  otherwise each stripped copy that has one; and both joins of a line
  continuation. Pieces are cut inside whichever copy is judged.
- The AI-attribution check: still on the whole copy.
- Every existing message line. One new stderr line is added after the two
  existing sign-off lines, only when the judged copy has more than one
  commit-bearing piece: it says the command has several commits and each needs
  its own sign-off.

### Behaviour changes

| Command | Today | After |
|---|---|---|
| `git commit -s -m a && git commit -m b` | allow | block |
| `git commit -m a; git commit -s -m b` | allow | block |
| `git commit -m x # --no-edit` | allow | block |
| `git commit --amend --no-edit` | allow | block |
| `git commit --amend --no-edit -s` | allow | allow |
| `git commit -m "fix a; b" -s` | allow | allow |
| `git commit -s -m "say git commit twice"` | allow | allow |
| message with `Signed-off-by:` on a later line, no `-s` | allow | allow |
| `git -C . commit -s -m a && git -C . commit -m b` | allow | block |

### Known limits, to pin in the suite and list in the README

- New false block: a signed commit whose message has a line starting with
  `git commit`, or has it right after `;`, `&` or `|`. None of the 307 commits
  in the history has one. Reword the message.
- Still missed: a second commit behind a prefix word
  (`git commit -s -m a && time git commit -m b`).
- Still missed: a sign-off flag that belongs to a later command in the same
  piece (`git commit -m a && grep -s x f`).
- Still missed: a later commit written with git global options when the
  command also has a plain one
  (`git commit -s -m a && git -C . commit -m b`), because the original copy
  decides and does not show the second commit as a start.

## Tests and verification

- Flip the two pinned false negatives to `block`, and
  `git commit --amend --no-edit` to `block`; mark each
  `# was allowed on main`.
- Add cases for every row of the table, for three commits, for commits
  separated by a newline, `;`, `&&`, `||` and `|`, for the heredoc message
  form (`-m "$(cat <<'EOF' … EOF)"`) signed by flag and by trailer, for both
  continuation joins, and for each known limit.
- The suite passes under bash 5 and `/bin/bash` 3.2, including the 200 KB
  cases.
- Differential check against the current hooks with the monotone fuzzer:
  `check-dco` may only get stricter.

## Docs

- `.github/hooks/README.md`: replace the "judges the whole command" known
  limit with the per-commit rule and the limits above.
- No wiki, features-page or AGENTS.md change: agent tooling only.

## Left to the builder

How the pieces are cut (a marker inserted by sed and split in bash is one
way), as long as it works with BSD and GNU sed under `LC_ALL=C`, fails closed
if the cutting fails, and stays fast on a 200 KB command.

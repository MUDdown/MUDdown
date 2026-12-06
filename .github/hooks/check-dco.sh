#!/usr/bin/env bash
# PreToolUse / Bash hook: enforce DCO sign-off on git commits and reject
# forbidden AI-attribution trailers per AGENTS.md "Pull Request Authoring".
#
# Input  : Claude Code hook JSON on stdin (tool_input.command).
# Output : exit 0 to allow; exit 2 + stderr to block.
#
# Only inspects `git commit` invocations; passes through everything else.

# Strict mode: -e exits on command failure, -u on unset vars, -o pipefail
# propagates non-zero exits through pipelines so JSON-parsing or sed pipelines
# don't fail silently.
set -euo pipefail
# Bytes, not characters: in a UTF-8 locale grep and sed misjudge a line that
# holds an invalid byte, and the hook would let it through.
export LC_ALL=C
# Fail closed: a hook that dies for any reason other than its own allow (0) or
# block (2) would let the command run, so turn every other status into a block.
trap 'status=$?; if [ "$status" -ne 0 ] && [ "$status" -ne 2 ]; then echo "[check-dco] ERROR: hook failed unexpectedly (status $status), blocking." >&2; exit 2; fi' EXIT
# Every check below relies on grep and sed. If either is unusable, block.
if ! grep -q x <<< x || [ "$(printf a | sed -E 's/(a)/b/')" != b ]; then
  echo "[check-dco] ERROR: self-test failed (grep or sed unusable), blocking." >&2
  exit 2
fi

# Read the full stdin JSON.
payload="$(cat || true)"
if [ -z "$payload" ]; then
  echo "[check-dco] ERROR: empty hook payload — blocking." >&2
  exit 2
fi

# Extract the bash command. Prefer jq for robust JSON parsing of the Claude
# Code hook envelope. The sed fallback below is best-effort: it cannot fully
# handle escaped quotes, embedded newlines, or other JSON escapes inside
# .tool_input.command. Install jq for accurate parsing —
# `brew install jq` / `apt install jq`.
if command -v jq >/dev/null 2>&1; then
  # Fail-closed: if jq cannot parse the payload (malformed JSON, truncated
  # input, encoding issues), block the operation rather than passing through
  # with an empty cmd (which would silently allow every dangerous command).
  if ! cmd="$(printf '%s' "$payload" | jq -r '(.tool_input.command // "") | if type == "string" then . else "" end' 2>/dev/null)"; then
    echo "[check-dco] ERROR: jq failed to parse hook payload — blocking." >&2
    exit 2
  fi
else
  echo "[check-dco] warning: jq not found; using best-effort sed fallback (escaped quotes may be mis-parsed)" >&2
  # Match the first "command":"..." value, stopping at the first unescaped
  # double quote (character class [^"]*). Escaped quotes inside the value
  # WILL truncate the match — accept that and rely on jq for correctness.
  # LC_ALL=C: in a UTF-8 locale sed fails on an invalid byte and the command
  # would read as empty.
  if ! cmd="$(printf '%s' "$payload" | LC_ALL=C sed -n 's/.*"command"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n1)"; then
    echo "[check-dco] ERROR: could not read the command from the payload — blocking." >&2
    exit 2
  fi
fi

# A backslash-newline becomes $2 (bash deletes it, but `\\` + newline is an
# escaped backslash and a real line end, so the caller judges both a space and
# nothing) and each run of spaces and tabs becomes one space, so extra
# whitespace can't hide a command from a check. Newlines stay: several checks
# work line by line. Same function in block-dangerous.sh: keep them in sync.
normalize_cmd() {
  local nl=$'\n' s
  s="${1//\\$nl/$2}"
  printf '%s' "$s" | LC_ALL=C sed -E 's/[[:blank:]]+/ /g'
}
raw_cmd="$cmd"
if ! cmd="$(normalize_cmd "$raw_cmd" " ")" || ! cmd_glued="$(normalize_cmd "$raw_cmd" "")"; then
  echo "[check-dco] ERROR: could not normalise the command — blocking." >&2
  exit 2
fi
if [ -z "$cmd" ] || [ -z "$cmd_glued" ]; then
  echo "[check-dco] ERROR: no command in the hook payload — blocking." >&2
  exit 2
fi

# Drop git's global options (`git -C dir`, `-c key=value`, `--git-dir=x`,
# `--no-pager`, …) so `git -C . commit` is checked like `git commit`.
# Options that take a separate value consume the next word ($2 says what a
# word is); `-e t` skips the generic strip on a pass that removed a valued
# option, so `git -c a=b -C . commit` loses `-C .` whole. Same function in
# block-dangerous.sh: keep them in sync.
strip_git_global_opts() {
  local s="$1" word="$2" prev="" passes=0
  while [ "$s" != "$prev" ]; do
    [ "$passes" -lt 64 ] || return 1
    passes=$((passes + 1))
    prev="$s"
    s="$(printf '%s' "$s" | LC_ALL=C sed -E \
      -e "s/(^|[[:space:]])git[[:space:]]+(-C|-c|--git-dir|--work-tree|--namespace|--config-env|--attr-source)[[:space:]]+$word/\\1git/g" \
      -e t \
      -e "s/(^|[[:space:]])git[[:space:]]+-($word)?/\\1git/g")" || return 1
  done
  printf '%s' "$s"
}
# Regexes can't parse shell quoting, so judge three copies, each on its own:
# the original, a copy whose words may be quoted (`-C "my dir"`), and a copy
# that treats quotes as ordinary characters (so a quote closing an earlier
# string, as in `grep "use git -C" f && git -C . commit`, can't swallow the
# rest). A flag in one copy never counts for a commit found in another.
# Stripping can then only add matches, never hide one. If the stripping fails
# (a sed error, or more than 64 passes), the hook blocks.
if ! cmd_quoted="$(strip_git_global_opts "$cmd" "((\"[^\"]*\"|'[^']*'|[^[:space:]\"'])+)")" ||
   ! cmd_plain="$(strip_git_global_opts "$cmd" "([^[:space:]]+)")"; then
  echo "[check-dco] ERROR: could not strip git global options — blocking." >&2
  exit 2
fi
# Bash deletes a backslash-newline, so a path or word can continue across it
# (`rm -rf build\\` + newline + `out` is `buildout`). Judge that join too, but
# only when it differs from the space join, so ordinary commands pay nothing.
if [ "$cmd_glued" != "$cmd" ]; then
  if ! glued_quoted="$(strip_git_global_opts "$cmd_glued" "((\"[^\"]*\"|'[^']*'|[^[:space:]\"'])+)")" ||
     ! glued_plain="$(strip_git_global_opts "$cmd_glued" "([^[:space:]]+)")"; then
    echo "[check-dco] ERROR: could not strip git global options — blocking." >&2
    exit 2
  fi
fi

# Token-boundary match so other subcommands like `git commit-tree` /
# `git commit-graph` are not falsely treated as commits.
has_commit() {
  grep -qE '(^|[[:space:]])git[[:space:]]+commit([[:space:]]|$)' <<< "$1"
}

# A commit start is `git commit` at the start of a line or right after `;`,
# `&` or `|`. mark_commits turns any marker byte already in the text into
# another non-blank byte (deleting it could join `--sign` and `off`), then puts
# one just before each start, so the text splits into one piece per commit.
COMMIT_MARK=$'\001'
COMMIT_MARK_SUB=$'\002'
mark_commits() {
  printf '%s' "${1//$COMMIT_MARK/$COMMIT_MARK_SUB}" |
    LC_ALL=C sed -E "s/(^|[;&|])([[:blank:]]*git[[:blank:]]+commit([[:space:]]|\$))/\\1$COMMIT_MARK\\2/g"
}

# A sign-off flag (-s, --signoff, or any short-flag bundle containing `s`,
# such as -sm or -vs) or a `Signed-off-by:` trailer. Flags match only as
# standalone words, so `--option-sm` or `--my-signoff-thing` don't count; a
# word ends at a blank, the end of a line, or a `;`, `&` or `|` (`-s;`). The
# trailer is searched in the whole piece rather than a parsed message body,
# which was brittle for heredocs and multi-line quoted messages.
has_signoff() {
  # Shortcut without a fork for the usual ` -s ` / ` --signoff `; the regex
  # below matches these too.
  case "$1" in
    *[[:space:]]-s[[:space:]]* | *[[:space:]]--signoff[[:space:]]*) return 0 ;;
  esac
  grep -qE '(^|[[:space:]])(-[a-zA-Z]*s[a-zA-Z]*|--signoff)([[:space:]]|[;&|]|$)' <<< "$1" ||
    grep -qE 'Signed-off-by:[[:space:]]+.+<.+@.+>' <<< "$1"
}

# The checks on one copy of the command. Exits 2 to refuse; returns when the
# copy is fine.
check_copy() {
  local cmd="$1" marked rest piece first=true commits=0 unsigned=false

  # Each commit needs its own sign-off: cut the copy at each commit start and
  # judge every piece that holds a commit. A piece after a marker starts with
  # the commit (after optional blanks); only the text before the first marker
  # may hold none. A piece runs to the next marker, so a later command's `-s`
  # or trailer in the same piece still counts (a known limit).
  if ! marked="$(mark_commits "$cmd")"; then
    echo "[check-dco] ERROR: could not split the command into commits — blocking." >&2
    exit 2
  fi
  rest="$marked"
  while :; do
    piece="${rest%%"$COMMIT_MARK"*}"
    if [ "$first" = false ] || has_commit "$piece"; then
      commits=$((commits + 1))
      if ! has_signoff "$piece"; then
        unsigned=true
      fi
    fi
    first=false
    [ "$piece" != "$rest" ] || break
    # Cut by length: `${rest#*mark}` measured quadratic in the piece's length
    # (18 s for 200 KB before a commit).
    rest="${rest:$((${#piece} + 1))}"
  done
  # Defensive: the caller saw a commit in this copy, so some piece holds it and
  # this cannot trigger. If marking and has_commit ever disagree, judge the
  # whole copy as before rather than let it through.
  if [ "$commits" -eq 0 ] && ! has_signoff "$cmd"; then
    unsigned=true
  fi

  if [ "$unsigned" = true ]; then
    echo "[check-dco] Refusing 'git commit' without DCO sign-off." >&2
    echo "[check-dco] Add -s (or include a 'Signed-off-by:' trailer) per AGENTS.md." >&2
    if [ "$commits" -gt 1 ]; then
      echo "[check-dco] This command has several commits; each needs its own sign-off." >&2
    fi
    exit 2
  fi

  # Reject forbidden AI-attribution trailers (case-insensitive). Scan the whole
  # $cmd — not a parsed message body — so HEREDOCs (`-m "$(cat <<'EOF'...EOF)"`)
  # and multi-line quoted messages cannot bypass the check.
  local forbidden_re='(Co-Authored-By:[[:space:]]*(Claude|Copilot|ChatGPT|GPT)|Generated with \[?Claude Code|🤖 Generated with|Generated by (Claude|Copilot|ChatGPT))'
  if grep -qiE "$forbidden_re" <<< "$cmd"; then
    echo "[check-dco] Refusing commit: AI-attribution trailer detected." >&2
    echo "[check-dco] AGENTS.md forbids AI co-author trailers and generation banners in commit messages." >&2
    exit 2
  fi
}

# Pass through anything that isn't a `git commit` invocation. When the
# original has the commit, it alone decides; otherwise a commit that only
# appears once git's global options are stripped is judged on the stripped
# copy that shows it. Run on each join of a line continuation.
judge() {
  if has_commit "$1"; then
    check_copy "$1"
  else
    if has_commit "$2"; then
      check_copy "$2"
    fi
    if has_commit "$3"; then
      check_copy "$3"
    fi
  fi
}

judge "$cmd" "$cmd_quoted" "$cmd_plain"
if [ "$cmd_glued" != "$cmd" ]; then
  judge "$cmd_glued" "$glued_quoted" "$glued_plain"
fi

exit 0

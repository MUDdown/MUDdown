#!/usr/bin/env bash
# PreToolUse / Bash hook: block hard-to-reverse operations per AGENTS.md
# § "Agent Hooks". Allows the human to override by running the command
# manually outside the agent.
#
# Input  : Claude Code hook JSON on stdin (tool_input.command, permission_mode).
# Output : exit 0 to allow; exit 2 + stderr to block; exit 0 + a
#          permissionDecision "ask" JSON on stdout to make Claude Code
#          prompt the human (see ask_human below).

set -uo pipefail
# No pathname expansion: the unquoted word loops below must judge the words as
# written, not what a glob matches in the hook's own working directory.
set -f
# A closed stdout must surface as a failed write (handled where the ask
# decision is printed), not as a SIGPIPE exit that Claude Code ignores.
trap '' PIPE
# Bytes, not characters: in a UTF-8 locale grep and sed misjudge a line that
# holds an invalid byte, and the hook would let it through.
export LC_ALL=C
# Fail closed: a hook that dies for any reason other than its own allow (0) or
# block (2) would let the command run, so turn every other status into a block.
trap 'status=$?; if [ "$status" -ne 0 ] && [ "$status" -ne 2 ]; then echo "[block-dangerous] ERROR: hook failed unexpectedly (status $status), blocking." >&2; exit 2; fi' EXIT
# Every check below relies on grep and sed. If either is unusable, block.
if ! grep -q x <<< x || [ "$(printf a | sed -E 's/(a)/b/')" != b ]; then
  echo "[block-dangerous] ERROR: self-test failed (grep or sed unusable), blocking." >&2
  exit 2
fi

payload="$(cat || true)"
if [ -z "$payload" ]; then
  echo "[block-dangerous] ERROR: empty hook payload — blocking." >&2
  exit 2
fi
# Prefer jq for robust JSON parsing of the Claude Code hook envelope.
# The sed fallback below is best-effort: it cannot fully handle escaped
# quotes, embedded newlines, or other JSON escapes inside .tool_input.command.
# Install jq for accurate parsing — `brew install jq` / `apt install jq`.
if command -v jq >/dev/null 2>&1; then
  # Fail-closed: jq parse failure (malformed JSON, truncated input) blocks
  # rather than passing through with an empty cmd that would silently
  # bypass every dangerous-pattern check below.
  if ! cmd="$(printf '%s' "$payload" | jq -r '(.tool_input.command // "") | if type == "string" then . else "" end' 2>/dev/null)"; then
    echo "[block-dangerous] ERROR: jq failed to parse hook payload — blocking." >&2
    exit 2
  fi
  mode="$(printf '%s' "$payload" | jq -r '.permission_mode // ""' 2>/dev/null)"
else
  echo "[block-dangerous] warning: jq not found; using best-effort sed fallback (escaped quotes may be mis-parsed)" >&2
  # Match the first "command":"..." value, stopping at the first unescaped
  # double quote (character class [^"]*). Escaped quotes inside the value
  # WILL truncate the match — accept that and rely on jq for correctness.
  # LC_ALL=C: in a UTF-8 locale sed fails on an invalid byte and the command
  # would read as empty.
  if ! cmd="$(printf '%s' "$payload" | LC_ALL=C sed -n 's/.*"command"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n1)"; then
    echo "[block-dangerous] ERROR: could not read the command from the payload — blocking." >&2
    exit 2
  fi
  mode="$(printf '%s' "$payload" | LC_ALL=C sed -n 's/.*"permission_mode"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n1)"
fi

# A backslash-newline becomes $2 (bash deletes it, but `\\` + newline is an
# escaped backslash and a real line end, so the caller judges both a space and
# nothing) and each run of spaces and tabs becomes one space, so extra
# whitespace can't hide a command from a check. Newlines stay: several checks
# work line by line. Same function in check-dco.sh: keep them in sync.
normalize_cmd() {
  local nl=$'\n' s
  s="${1//\\$nl/$2}"
  printf '%s' "$s" | LC_ALL=C sed -E 's/[[:blank:]]+/ /g'
}
raw_cmd="$cmd"
if ! cmd="$(normalize_cmd "$raw_cmd" " ")" || ! cmd_glued="$(normalize_cmd "$raw_cmd" "")"; then
  echo "[block-dangerous] ERROR: could not normalise the command — blocking." >&2
  exit 2
fi
if [ -z "$cmd" ] || [ -z "$cmd_glued" ]; then
  echo "[block-dangerous] ERROR: no command in the hook payload — blocking." >&2
  exit 2
fi

# Drop git's global options (`git -C dir`, `-c key=value`, `--git-dir=x`,
# `--no-pager`, …) so `git -C . push --force` is checked like
# `git push --force`. Options that take a separate value consume the next
# word ($2 says what a word is); `-e t` skips the generic strip on a pass
# that removed a valued option, so `git -c a=b -C . push` loses `-C .`
# whole. Same function in check-dco.sh: keep them in sync.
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
# rest). A flag in one copy never counts for a command found in another.
# Stripping can then only add matches, never hide one. If the stripping fails
# (a sed error, or more than 64 passes), the hook blocks.
if ! cmd_quoted="$(strip_git_global_opts "$cmd" "((\"[^\"]*\"|'[^']*'|[^[:space:]\"'])+)")" ||
   ! cmd_plain="$(strip_git_global_opts "$cmd" "([^[:space:]]+)")"; then
  echo "[block-dangerous] ERROR: could not strip git global options — blocking." >&2
  exit 2
fi
# Bash deletes a backslash-newline, so a path or word can continue across it
# (`rm -rf build\\` + newline + `out` is `buildout`). Judge that join too, but
# only when it differs from the space join, so ordinary commands pay nothing.
if [ "$cmd_glued" != "$cmd" ]; then
  if ! glued_quoted="$(strip_git_global_opts "$cmd_glued" "((\"[^\"]*\"|'[^']*'|[^[:space:]\"'])+)")" ||
     ! glued_plain="$(strip_git_global_opts "$cmd_glued" "([^[:space:]]+)")"; then
    echo "[block-dangerous] ERROR: could not strip git global options — blocking." >&2
    exit 2
  fi
fi

# block() exits the script with status 2 (Claude Code's "deny" signal).
# Note: `exit 2` here terminates the entire hook process, not just the
# function — do not refactor this into a subshell ($(block ...) etc.) or
# the exit will only kill the subshell and the dangerous command will run.
block() {
  echo "[block-dangerous] Refusing: $1" >&2
  echo "[block-dangerous] Run manually outside the agent if intentional." >&2
  exit 2
}

# ask_human() records a command that may run only after it is approved in
# Claude Code's permission prompt (the human, in an interactive session).
# The decision is emitted at the end of the script, after every block()
# check has run, so a chained command (`git branch -D x && npm publish`) is
# still blocked outright. Claude Code documents a hook "ask" as prompting in
# the default and auto modes only, so every other mode (or a payload without
# permission_mode) blocks instead. Reasons are printed into JSON unescaped:
# keep them fixed strings with no `"`, `\` or `%`.
ask_reason=""
ask_human() {
  case "$mode" in
    default|auto) ask_reason="$1" ;;
    *) block "$1 (permission_mode=${mode:-unset} cannot prompt)" ;;
  esac
}

# The flag and path rules for the words that follow one `rm` ($1). Skips any
# flag-like token (`-*`/`--*`) so all path arguments are inspected regardless
# of flag layout. Calls block(), so never run it in a subshell or a pipeline.
check_rm_args() {
  local has_r=false has_f=false paths="" tok name
  for tok in $1; do
    case "$tok" in
      "") ;;
      --recursive|--recursive=*|-R|-r) has_r=true ;;
      --force|--force=*) has_f=true ;;
      --*) ;; # other long-form flag, ignore
      -*)
        # short-flag bundle — inspect chars
        case "$tok" in *[rR]*) has_r=true ;; esac
        case "$tok" in *f*)    has_f=true ;; esac
        ;;
      *) paths="$paths $tok" ;;
    esac
  done
  if [ "$has_r" = true ] && [ "$has_f" = true ]; then
    for tok in $paths; do
      case "$tok" in
        /|/*|"~"|"~/"*|"${HOME:-/}"*)
          block "rm -rf with absolute path: $tok" ;;
        *..*|.[*?[]*|*/.[*?[]*)
          # A component that starts with `.` and a glob (`.?`, `.*`, `.[.]`)
          # matches `..` in bash before 5.2; globs are not expanded here.
          block "rm -rf with parent traversal: $tok" ;;
        node_modules|dist|.turbo|coverage|.astro|.expo|build|out|target|.next|.nuxt|.svelte-kit|tmp|.tmp|.cache|node_modules/*|dist/*|.turbo/*|coverage/*|.astro/*|.expo/*|build/*|out/*|target/*|.next/*|.nuxt/*|.svelte-kit/*|tmp/*|.tmp/*|.cache/*)
          : ;; # safe build outputs
        .superpowers/sdd/?*)
          # One plan's scratch workspace (git-ignored), named plainly: no
          # glob, expansion, dot name or nested path, which could reach
          # every plan or more.
          name="${tok#.superpowers/sdd/}"
          case "${name%/}" in
            ""|.*|*[!A-Za-z0-9._-]*)
              block "rm -rf of SDD scratch takes one plain plan name: $tok" ;;
            *)
              ask_human "rm -rf of SDD scratch needs the human's approval." ;;
          esac ;;
        *)
          # Anything else under the workspace is also blocked — too risky.
          block "rm -rf outside build directories: $tok" ;;
      esac
      # A path that passed: judge it as bash reads it too. An expansion or a
      # brace can produce anything (`.{.,x}` is `..`), and quotes or
      # backslashes can hide `..` or a dot glob (`.''.`, `\.?`).
      case "$tok" in
        *[\$\`]*) block "rm -rf path holds an expansion the hook can't see: $tok" ;;
        *[{}]*) block "rm -rf path holds a brace expansion the hook can't see: $tok" ;;
      esac
      case "${tok//[\"\'\\]/}" in
        *..*|.[*?[]*|*/.[*?[]*) block "rm -rf with parent traversal: $tok" ;;
      esac
    done
  fi
}

# rm_args_end: an awk program that prints the words each `rm` gets. It reads
# the command as bash would: quote state carries across lines, a backslash
# escapes, `$$` is one word, and a `;`, `&` or `|` ends a command unless it is
# quoted, escaped or in a redirect (`2>&1`, `&>`, `>|`); a newline outside
# quotes ends one too. In each command that has an `rm` word (`rm`, or a word
# that reads as `rm` once quotes and backslashes are removed, or ends in
# `/rm`: `\rm`, `"rm"`, `/bin/rm`), it prints the text after the first one, so
# every argument of that command is judged (a later `"rm"` may only be an
# argument), and `rm -rf dist && ls` gives `-rf dist` and nothing for `ls`.
# When the text can't be read that simply (a quote still open at the end, a
# space-separated `rm` inside quotes as in `sh -c "x; rm …"`, a heredoc `<<`,
# or any `$(`, `$[`, `${`, backtick, `(` or `{` outside single quotes), it
# prints at least what main's check judged instead: when some line has a
# space-separated `rm`, the text after the first one on each such line (main
# took the last, so a later `rm` argument could hide earlier ones) and every
# other line whole, all on one line so they are judged together.
# Each printed line is judged on its own.
rm_args_end='
function firstrm(s,   i, n) {
  n = length(s)
  for (i = 1; i < n; i++)
    if (rmat(s, i)) return i
  return 0
}
function rmat(s, i) {
  return substr(s, i, 2) == "rm" && (i == 1 || substr(s, i - 1, 1) ~ /[ \t]/) && substr(s, i + 2, 1) ~ /[ \t]/
}
function after(s, r,   a) {
  a = substr(s, r + 2)
  sub(/^[ \t]+/, "", a)
  return a
}
function isrm(w) {
  return w == "rm" || (length(w) > 3 && substr(w, length(w) - 2) == "/rm")
}
{ L[NR] = $0 }
END {
  q = ""; whole = 0; nout = 0
  for (l = 1; l <= NR && !whole; l++) {
    s = L[l]; n = length(s); w = ""; inw = 0; rmend = 0
    for (i = 1; i <= n + 1; i++) {
      c = substr(s, i, 1); d = substr(s, i + 1, 1)
      if (q != "" && i <= n && rmat(s, i)) { whole = 1; break }
      if (q == "s") { if (c == "\047") q = ""; else w = w c; continue }
      if (q == "a") { if (c == "\\") { w = w d; i++ } else if (c == "\047") q = ""; else w = w c; continue }
      if (c == "\\") { w = w d; i++; inw = 1; continue }
      if (c == "$" && d == "$") { w = w "$$"; i++; inw = 1; continue }
      if (c == "`" || (c == "$" && (d == "(" || d == "[" || d == "{"))) { whole = 1; break }
      if (q == "d") { if (c == "\"") q = ""; else w = w c; continue }
      if (c == "\047") { q = "s"; inw = 1; continue }
      if (c == "\"") { q = "d"; inw = 1; continue }
      if (c == "$" && d == "\047") { q = "a"; i++; inw = 1; continue }
      if (c == "(" || c == "{" || (c == "<" && d == "<")) { whole = 1; break }
      sep = 0
      if (c == ";" || c == "&" || c == "|") {
        p = substr(s, i - 1, 1)
        if (c == "&" && d == ">") { w = w c d; i++; inw = 1; continue }
        if (p == ">" || p == "<") { w = w c; inw = 1; continue }
        sep = 1
      }
      if (sep || c == "" || c == " " || c == "\t") {
        if (inw && isrm(w) && !rmend) rmend = i
        w = ""; inw = 0
        if (sep || c == "") {
          if (rmend) O[++nout] = substr(s, rmend, i - rmend)
          rmend = 0
        }
        continue
      }
      w = w c; inw = 1
    }
    if (q != "") whole = 1
  }
  if (!whole) {
    for (k = 1; k <= nout; k++) print O[k]
    exit
  }
  for (l = 1; l <= NR; l++) if (firstrm(L[l])) break
  if (l > NR) exit
  a = ""
  for (l = 1; l <= NR; l++) {
    s = L[l]; r = firstrm(s)
    a = a " " (r ? after(s, r) : s)
  }
  print a
}'

# Every check, run on one copy of the command. block() exits the hook at once
# and ask_human() only records its reason, so call this directly, never in a
# subshell or a pipeline.
check_copy() {
  local cmd="$1"
  local args pieces piece found rest word nl=$'\n'
  # git push --force / --force-with-lease / -f (also when bundled, e.g. -fu/-uf)
  # and force-push refspec ("+ref:ref"). Only inspect when the command actually
  # contains a `git push` invocation.
  if grep -qE '(^|[[:space:]])git[[:space:]]+push([[:space:]]|$)' <<< "$cmd"; then
    # Long forms: --force and --force-with-lease (with optional =value).
    if grep -qE -- '--force(-with-lease)?($|=|[[:space:]])' <<< "$cmd"; then
      block "git push --force is not allowed via the agent."
    fi
    # Short-flag bundle containing 'f' anywhere, e.g. -f, -fu, -uf, -vf.
    if grep -qE '(^|[[:space:]])-[a-zA-Z]*f[a-zA-Z]*([[:space:]]|$)' <<< "$cmd"; then
      block "git push -f (force) is not allowed via the agent."
    fi
    # Refspec with leading '+' (force-push): a space followed by '+' then a
    # non-space token. Avoids matching stray pluses elsewhere in the command.
    if grep -qE '[[:space:]]\+[^[:space:]]' <<< "$cmd"; then
      block "git push with force refspec (+ref) is not allowed via the agent."
    fi
  fi

  # git reset --hard
  # The two words may come in either order (`echo --hard | xargs git reset`).
  case "$cmd" in
    *"git reset"*)
      case "$cmd" in
        *" --hard"*) block "git reset --hard is not allowed via the agent." ;;
      esac ;;
  esac

  # git commit --no-verify (bypasses pre-commit hooks). Detect both the long
  # form and any short-flag bundle containing 'n' (e.g. -n, -nm, -nv, -na).
  if grep -qE '(^|[[:space:]])git[[:space:]]+commit([[:space:]]|$)' <<< "$cmd"; then
    if grep -qE -- '--no-verify($|=|[[:space:]])' <<< "$cmd"; then
      block "git commit --no-verify bypasses pre-commit hooks."
    fi
    if grep -qE '(^|[[:space:]])-[a-zA-Z]*n[a-zA-Z]*([[:space:]]|$)' <<< "$cmd"; then
      block "git commit -n (no-verify) bypasses pre-commit hooks."
    fi
  fi

  # git clean with -f (any short-flag bundle containing 'f', e.g. -f, -fd,
  # -fx, -fdx and all permutations) or --force. All variants delete untracked
  # files / directories without confirmation.
  if grep -qE '(^|[[:space:]])git[[:space:]]+clean([[:space:]]|$)' <<< "$cmd"; then
    if grep -qE '(^|[[:space:]])-[a-zA-Z]*f[a-zA-Z]*([[:space:]]|$)' <<< "$cmd"; then
      block "git clean -f (deletes untracked files) is not allowed via the agent."
    fi
    if grep -qE -- '--force($|=|[[:space:]])' <<< "$cmd"; then
      block "git clean --force is not allowed via the agent."
    fi
  fi

  # Working-tree discard / branch force-delete. AGENTS.md lists these under
  # the operationalSafety / "Agent Hooks" sections as hard-to-reverse and not
  # to be used as shortcuts.
  case "$cmd" in
    *"git restore ."*|*"git restore -- "*)
      block "git restore (working-tree discard) is not allowed via the agent." ;;
    *"git checkout ."*|*"git checkout -- "*)
      block "git checkout . / -- (working-tree discard) is not allowed via the agent." ;;
  esac
  # Branch force-delete. Flags are checked within each `git branch` call (up to
  # the next ; & or |), so `git branch --show-current && test -f x` is not
  # mistaken for one. The loop reads a here-string, not a pipe, so block()
  # inside ask_human still exits the hook itself.
  branch_calls="$(printf '%s\n' "$cmd" | grep -oE '(^|[[:space:]])git[[:space:]]+branch([[:space:]][^;&|]*)?' || true)"
  while IFS= read -r call; do
    [ -n "$call" ] || continue
    if grep -qE '[[:space:]]-[a-zA-Z]*D[a-zA-Z]*([[:space:]]|$)' <<< "$call"; then
      ask_human "git branch -D (force-delete branch) needs the human's approval."
    fi
    # A delete flag plus a force flag in any form: -df, -fd, -d -f, --delete -f,
    # --delete --force, and so on.
    if grep -qE -- '[[:space:]](-[a-zA-Z]*d[a-zA-Z]*|--delete)([[:space:]]|$)' <<< "$call" &&
       grep -qE -- '[[:space:]](-[a-zA-Z]*f[a-zA-Z]*|--force)([[:space:]]|$)' <<< "$call"; then
      ask_human "git branch --delete --force needs the human's approval."
    fi
  done <<< "$branch_calls"

  # npm publish (block direct invocation only — not packages whose names happen
  # to contain "publish")
  case "$cmd" in
    *"npm publish"*)
      block "npm publish is not allowed via the agent." ;;
  esac

  # rm -rf with absolute paths or parent traversal — only allow inside known
  # build/output directories. Handles separated (`rm -r -f`) and long-form
  # (`rm --recursive --force`) flags as well as the contiguous `rm -rf` form.
  if grep -q 'rm' <<< "$cmd"; then
    # Judge the words each `rm` gets (see rm_args_end).
    if ! args="$(printf '%s\n' "$cmd" | LC_ALL=C awk "$rm_args_end")"; then
      block "could not read the rm arguments"
    fi
    while IFS= read -r word; do
      check_rm_args "$word"
    done <<< "$args"
  fi
  # The check above judges only the last `rm` on each line. So also split into
  # pieces at every newline, `;`, `&` and `|`, and judge the words after the
  # first word of each piece that is exactly `rm`. Both checks stay: a quoted
  # separator over-splits this one and cuts an `rm` off from its flags
  # (`rm "a;b" -rf src`), which the check above still sees.
  pieces="${cmd//[;&|]/$nl}"
  while IFS= read -r piece; do
    found=false
    rest=""
    for word in $piece; do
      if [ "$found" = true ]; then
        rest="$rest $word"
      elif [ "$word" = rm ]; then
        found=true
      fi
    done
    if [ "$found" = true ]; then
      check_rm_args "$rest"
    fi
  done <<< "$pieces"
}

check_copy "$cmd"
check_copy "$cmd_quoted"
check_copy "$cmd_plain"
if [ "$cmd_glued" != "$cmd" ]; then
  check_copy "$cmd_glued"
  check_copy "$glued_quoted"
  check_copy "$glued_plain"
fi

if [ -n "$ask_reason" ]; then
  printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"[block-dangerous] %s"}}\n' "$ask_reason" ||
    block "$ask_reason (could not write the ask decision)"
fi
exit 0

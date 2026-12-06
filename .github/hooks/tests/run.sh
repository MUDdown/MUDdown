#!/usr/bin/env bash
# Test runner for the PreToolUse agent hooks (block-dangerous.sh, check-dco.sh).
# It only pipes JSON into the hooks; no case ever executes a command.
#
#   bash .github/hooks/tests/run.sh
#   HOOK_BASH=/bin/bash bash .github/hooks/tests/run.sh    # the macOS system bash
#   HOOK_DIR=/path/to/hooks bash .github/hooks/tests/run.sh # hooks to test
#
# Must run under bash 3.2 (macOS). Needs jq.

set -u

TESTS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$TESTS_DIR/../../.." && pwd)"
HOOK_DIR_OVERRIDDEN="${HOOK_DIR:+yes}"
# Absolute, since the hooks run from another directory (HOOK_CWD below).
HOOK_DIR="$(cd "${HOOK_DIR:-$TESTS_DIR/..}" && pwd)" || { echo "hook tests: HOOK_DIR not found" >&2; exit 1; }

if ! command -v jq >/dev/null 2>&1; then
  echo "hook tests: jq is required to build payloads and judge ask output (brew install jq / apt install jq)" >&2
  exit 1
fi
HOOK_BASH="$(command -v "${HOOK_BASH:-bash}")" || { echo "hook tests: HOOK_BASH not found" >&2; exit 1; }
case "$HOOK_BASH" in /*) ;; *) HOOK_BASH="$PWD/$HOOK_BASH" ;; esac # the hooks run from HOOK_CWD

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# The hooks run from this directory. Its plan directories give a glob in an
# rm argument something to match, so a hook that expands it gets caught.
HOOK_CWD="$TMP/cwd"
mkdir -p "$HOOK_CWD/.superpowers/sdd/a1" "$HOOK_CWD/.superpowers/sdd/b"

PASSED=0
FAILED=0
SECTION=""
HOOK_RC=0
HOOK_OUT=""
HOOK_ERR=""

section() { SECTION="$1"; }

# payload <mode> <command>: the hook JSON. The command goes in on stdin, not as
# an argument: Linux caps one argument at 128 KB and some cases are longer.
payload() {
  if [ "$1" = "-" ]; then
    printf '%s' "$2" | jq -Rsc '{tool_input:{command:.}}'
  else
    printf '%s' "$2" | jq -Rsc --arg m "$1" '{permission_mode:$m, tool_input:{command:.}}'
  fi
}

# run_hook <hook-file-name> <payload>: sets HOOK_RC, HOOK_OUT, HOOK_ERR.
run_hook() {
  # HOOK_ENV: extra NAME=value words (no spaces) for the hook's environment.
  if [ -n "${HOOK_PATH:-}" ]; then
    HOOK_OUT="$(cd "$HOOK_CWD" && printf '%s' "$2" | env ${HOOK_ENV:-} PATH="$HOOK_PATH" "$HOOK_BASH" "$HOOK_DIR/$1" 2>"$TMP/err")"
  else
    HOOK_OUT="$(cd "$HOOK_CWD" && printf '%s' "$2" | env ${HOOK_ENV:-} "$HOOK_BASH" "$HOOK_DIR/$1" 2>"$TMP/err")"
  fi
  HOOK_RC=$?
  HOOK_ERR="$(cat "$TMP/err")"
}

# check <label> <block|ask|allow> [stderr-substring]: judges the last run_hook.
check() {
  local label="$1" want="$2" sub="${3:-}" ok=1
  case "$want" in
    block) [ "$HOOK_RC" -eq 2 ] || ok=0 ;;
    allow) { [ "$HOOK_RC" -eq 0 ] && [ -z "$HOOK_OUT" ]; } || ok=0 ;;
    ask)
      { [ "$HOOK_RC" -eq 0 ] &&
        printf '%s' "$HOOK_OUT" | jq -es 'length == 1 and .[0].hookSpecificOutput.permissionDecision == "ask"' >/dev/null 2>&1; } || ok=0 ;;
  esac
  if [ -n "$sub" ]; then
    case "$HOOK_ERR" in *"$sub"*) ;; *) ok=0 ;; esac
  fi
  if [ "$ok" -eq 1 ]; then
    PASSED=$((PASSED + 1))
  else
    FAILED=$((FAILED + 1))
    local shown="${label//$'\n'/\\n}" got_out="${HOOK_OUT//$'\n'/\\n}" got_err="${HOOK_ERR//$'\n'/\\n}"
    echo "FAIL [$SECTION] expected $want${sub:+ (stderr has \"$sub\")}, got rc=$HOOK_RC out=\"${got_out:0:60}\" err=\"${got_err:0:80}\" for: ${shown:0:120}"
  fi
}

expect_dangerous() { run_hook block-dangerous.sh "$(payload "$2" "$3")"; check "$3" "$1" "${4:-}"; }
expect_dco() { run_hook check-dco.sh "$(payload - "$2")"; check "$2" "$1" "${3:-}"; }

# tool_dir <name> <tool>...: a directory of symlinks to the named tools, for
# use as a hook's PATH. `tool=fail` makes a script that exits 1 instead.
tool_dir() {
  local dir="$TMP/tools-$1" t
  shift
  mkdir -p "$dir"
  for t in "$@"; do
    case "$t" in
      *=fail)
        printf '#!/bin/sh\nexit 1\n' > "$dir/${t%=fail}"
        chmod +x "$dir/${t%=fail}" ;;
      *) ln -s "$(command -v "$t")" "$dir/$t" ;;
    esac
  done
  printf '%s' "$dir"
}

# shellcheck source=/dev/null
. "$TESTS_DIR/block-dangerous.cases.sh" || { echo "run.sh: could not load block-dangerous.cases.sh" >&2; exit 1; }
# shellcheck source=/dev/null
. "$TESTS_DIR/check-dco.cases.sh" || { echo "run.sh: could not load check-dco.cases.sh" >&2; exit 1; }

section "raw payloads"
for hook in block-dangerous.sh check-dco.sh; do
  run_hook "$hook" 'not json'
  check "$hook: not json" block "jq failed to parse"
  run_hook "$hook" '{"tool_input":{}}'
  check "$hook: no command" block "no command in the hook payload" # was allowed on main: an empty command is never a real Bash call
  run_hook "$hook" '{"tool_input":{"command":null}}'
  check "$hook: null command" block "no command in the hook payload"
  run_hook "$hook" '{"tool_input":{"command":["git"]}}'
  check "$hook: array command" block "no command in the hook payload"
  run_hook "$hook" ''
  check "$hook: empty payload" block "empty hook payload"
done

section "sed fallback (no jq)"
HOOK_PATH="$(tool_dir nojq cat sed grep head)"
run_hook block-dangerous.sh "$(payload auto 'git branch -D foo')"
check "no jq: git branch -D foo, auto" ask
run_hook block-dangerous.sh "$(payload bypassPermissions 'git branch -D foo')"
check "no jq: git branch -D foo, bypassPermissions" block "permission_mode=bypassPermissions"
run_hook check-dco.sh "$(payload - 'git commit -m x')"
check "no jq: unsigned git commit" block "without DCO sign-off"
run_hook block-dangerous.sh "$(payload auto 'git  reset --hard')"
check "no jq: git  reset --hard (two spaces), auto" block "git reset --hard"
# \377 is not valid UTF-8; a UTF-8 locale must not make the sed fallback read an empty command.
HOOK_ENV="LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8"
run_hook block-dangerous.sh "$(printf '{"permission_mode":"auto","tool_input":{"command":"x\377 git push --force origin main"}}')"
check "no jq: invalid UTF-8 byte then a force push, UTF-8 locale" block "git push --force"
run_hook check-dco.sh "$(printf '{"tool_input":{"command":"x\377 git commit -m x"}}')"
check "no jq: invalid UTF-8 byte then an unsigned commit, UTF-8 locale" block "without DCO sign-off"
HOOK_ENV=""
HOOK_PATH=""

section "sed fallback: command not readable"
HOOK_PATH="$(tool_dir nocmd cat grep head)"
REAL_SED="$(command -v sed)"
cat > "$HOOK_PATH/sed" <<EOF
#!/bin/sh
case "\$*" in
  *'"command"'*) exit 1 ;;
esac
exec "$REAL_SED" "\$@"
EOF
chmod +x "$HOOK_PATH/sed"
for hook in block-dangerous.sh check-dco.sh; do
  run_hook "$hook" "$(payload auto 'git status')"
  check "$hook: no jq, the extracting sed failing" block "could not read the command from the payload"
done
HOOK_PATH=""

section "self-test: sed broken"
HOOK_PATH="$(tool_dir badsed cat grep head jq sed=fail)"
for hook in block-dangerous.sh check-dco.sh; do
  run_hook "$hook" "$(payload auto 'git status')"
  check "$hook: git status with sed broken" block "self-test failed"
done
HOOK_PATH=""

section "normalisation failure"
HOOK_PATH="$(tool_dir blanksed cat grep head jq)"
REAL_SED="$(command -v sed)"
cat > "$HOOK_PATH/sed" <<EOF
#!/bin/sh
case "\$*" in
  *'[[:blank:]]'*) exit 1 ;;
esac
exec "$REAL_SED" "\$@"
EOF
chmod +x "$HOOK_PATH/sed"
for hook in block-dangerous.sh check-dco.sh; do
  run_hook "$hook" "$(payload auto 'git status')"
  check "$hook: git status with the normalising sed failing" block "could not normalise"
done
HOOK_PATH=""

section "no tr"
HOOK_PATH="$(tool_dir notr cat sed grep head jq awk)"
run_hook block-dangerous.sh "$(payload auto 'rm -rf src && rm -rf dist')"
check "rm -rf src && rm -rf dist with tr missing" block "rm -rf outside build directories"
HOOK_PATH=""

section "no awk"
HOOK_PATH="$(tool_dir noawk cat sed grep head jq)"
run_hook block-dangerous.sh "$(payload auto 'rm -rf dist')"
check "rm -rf dist with awk missing" block "could not read the rm arguments"
run_hook block-dangerous.sh "$(payload auto 'git status')"
check "git status with awk missing" allow
HOOK_PATH=""

section "self-test: grep broken"
HOOK_PATH="$(tool_dir badgrep cat sed head jq grep=fail)"
for hook in block-dangerous.sh check-dco.sh; do
  run_hook "$hook" "$(payload auto 'git status')"
  check "$hook: git status with grep broken" block "self-test failed"
done
HOOK_PATH=""

section "stripping failure"
HOOK_PATH="$(tool_dir nostrip cat grep head jq)"
cat > "$HOOK_PATH/sed" <<EOF
#!/bin/sh
case "\$*" in
  *'git[[:space:]]+(-C'*) exit 1 ;;
esac
exec "$REAL_SED" "\$@"
EOF
chmod +x "$HOOK_PATH/sed"
for hook in block-dangerous.sh check-dco.sh; do
  run_hook "$hook" "$(payload auto 'git status')"
  check "$hook: git status with the stripping sed failing" block "could not strip git global options"
done
HOOK_PATH=""
MANY_OPTS=""
i=0
while [ "$i" -lt 100 ]; do MANY_OPTS="$MANY_OPTS -C ."; i=$((i + 1)); done
expect_dangerous block auto "git$MANY_OPTS push origin main" "could not strip git global options"
expect_dco block "git$MANY_OPTS commit -s -m x" "could not strip git global options"

section "closed stdout"
printf '%s' "$(payload auto 'git branch -D foo')" | "$HOOK_BASH" "$HOOK_DIR/block-dangerous.sh" >&- 2>"$TMP/err"
HOOK_RC=$?
HOOK_OUT=""
HOOK_ERR="$(cat "$TMP/err")"
check "git branch -D foo, auto, stdout closed" block "could not write the ask decision"

section "HOME unset"
HOOK_OUT="$(printf '%s' "$(payload auto 'git branch -D foo && rm -rf dist')" | env -u HOME "$HOOK_BASH" "$HOOK_DIR/block-dangerous.sh" 2>"$TMP/err")"
HOOK_RC=$?
HOOK_ERR="$(cat "$TMP/err")"
check "git branch -D foo && rm -rf dist, auto, HOME unset" ask

section "long commands"
PAD="$(head -c 50000 /dev/zero | tr '\0' x)"
PAD4="$PAD$PAD$PAD$PAD"
expect_dangerous block auto "git push --force fork main # $PAD" "git push --force"
expect_dangerous block auto "git push --force fork main # $PAD4" "git push --force"
expect_dangerous block auto "git -C . reset --hard # $PAD4" "git reset --hard"
expect_dangerous ask auto "git branch -D old # $PAD4"
expect_dco block "git commit -m x # $PAD" "without DCO sign-off"
expect_dco block "git -C . commit -m x # $PAD4" "without DCO sign-off"
expect_dco block "git commit -s -m \"x

Co-Authored-By: Claude <noreply@anthropic.com>\" # $PAD4" AI-attribution

section "shared functions"
for fn in strip_git_global_opts normalize_cmd; do
  a="$(sed -n "/^$fn() {\$/,/^}\$/p" "$HOOK_DIR/block-dangerous.sh")"
  b="$(sed -n "/^$fn() {\$/,/^}\$/p" "$HOOK_DIR/check-dco.sh")"
  if [ -n "$a" ] && [ "$a" = "$b" ]; then
    PASSED=$((PASSED + 1))
  else
    FAILED=$((FAILED + 1))
    echo "FAIL [shared functions] $fn is missing or differs between block-dangerous.sh and check-dco.sh"
  fi
done

if [ -z "$HOOK_DIR_OVERRIDDEN" ]; then
  section "symlink"
  saved_dir="$HOOK_DIR"
  HOOK_DIR="$REPO_ROOT/.claude/hooks"
  run_hook block-dangerous.sh "$(payload auto 'git reset --hard')"
  check "git reset --hard via .claude/hooks symlink" block "git reset --hard"
  HOOK_DIR="$saved_dir"
fi

# Each PreToolUse hook in the repo's settings must block when it fails to run,
# and its script must exist, since on Claude Code older than 2.1.295 a missing
# script silently disables the hook.
section "settings"
settings_ok() {
  if [ "$1" -eq 1 ]; then PASSED=$((PASSED + 1)); else FAILED=$((FAILED + 1)); echo "FAIL [settings] $2"; fi
}
if ! pre_hooks="$(jq -ce '.hooks.PreToolUse[].hooks[]' "$REPO_ROOT/.claude/settings.json" 2>/dev/null)"; then
  settings_ok 0 ".claude/settings.json is missing, unreadable or has no PreToolUse hooks"
else
  while IFS= read -r h; do
    cmd="$(printf '%s' "$h" | jq -r '.command // ""')"
    # Strip the prefix and concatenate: a substitution would turn `&` in the
    # repo path into the matched text on bash 5.2+, and quoting it breaks 3.2.
    case "$cmd" in
      '$CLAUDE_PROJECT_DIR'/*) path="$REPO_ROOT${cmd#\$CLAUDE_PROJECT_DIR}" ;;
      '${CLAUDE_PROJECT_DIR}'/*) path="$REPO_ROOT${cmd#\$\{CLAUDE_PROJECT_DIR\}}" ;;
      *) path="$cmd" ;;
    esac
    [ "$(printf '%s' "$h" | jq -r '.onFailure // ""')" = block ]
    settings_ok $((1 - $?)) "$cmd: must set \"onFailure\": \"block\""
    [ -f "$path" ] && [ -x "$path" ]
    settings_ok $((1 - $?)) "$cmd: is not an executable file"
  done <<< "$pre_hooks"
fi

if [ "$PASSED" -eq 0 ] && [ "$FAILED" -eq 0 ]; then
  echo "hook tests: no cases ran" >&2
  exit 1
fi
echo "hook tests: $PASSED passed, $FAILED failed"
[ "$FAILED" -eq 0 ]

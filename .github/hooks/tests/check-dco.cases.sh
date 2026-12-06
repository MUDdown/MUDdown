# Cases for check-dco.sh. Sourced by run.sh.
#   expect_dco <block|allow> <command> [stderr-substring]
# A trailing "# was allowed on main: …" (or "blocked") marks a verdict the change
# that added the case flipped, against main as it was then. "# known false
# block: …" and "# known false negative: …" pin a known limit.

section "unsigned commits"
expect_dco block 'git commit -m "x"' 'without DCO sign-off'
expect_dco block 'git -C . commit -m "x"' 'without DCO sign-off'
expect_dco block 'git -c user.name="A B" commit -m "x"' 'without DCO sign-off'
expect_dco block 'git --no-pager commit -m "x"' 'without DCO sign-off'
expect_dco block 'git -c a=b -c c=d commit -m x' 'without DCO sign-off'
expect_dco block 'git -C a -c c=d commit -m x' 'without DCO sign-off'
expect_dco block 'git --attr-source HEAD commit -m x' 'without DCO sign-off'
expect_dco block 'grep -n "use git -C" f.sh && git -C . commit -m "x"' 'without DCO sign-off'
expect_dco block 'git  commit -m x' 'without DCO sign-off'
expect_dco block $'git\tcommit -m x' 'without DCO sign-off'

section "signed commits and other subcommands"
expect_dco allow 'git -C . commit -s -m "x"'
expect_dco allow 'git -C . commit-tree abc'
expect_dco allow 'git commit-tree abc'
expect_dco allow 'git -C . status'
expect_dco allow 'git status'
expect_dco block '' 'no command in the hook payload' # was allowed on main: an empty command is never a real Bash call
expect_dco allow 'git commit -s -m "docs: explain git -C . commit"'
expect_dco allow 'git commit -m "see git -C" -s -m "more"'
expect_dco block 'git commit --amend --no-edit' 'without DCO sign-off' # was allowed on main: --no-edit excused the commit
expect_dco allow 'git commit --amend --no-edit -s'
expect_dco block 'git commit -m x # --no-edit' 'without DCO sign-off' # was allowed on main: --no-edit anywhere skipped the check
expect_dco block 'git --help commit' 'without DCO sign-off' # a known false positive; leave it

section "unbalanced quote in a global option value"
expect_dco block 'git -c "a commit -m x' 'without DCO sign-off' # only the plain-word stripped copy sees the commit

section "sign-off forms"
expect_dco allow 'git commit --signoff -m x'
expect_dco allow 'git commit -sm x'
expect_dco allow 'git commit -vs -m x'
expect_dco block $'git commit -m "x\n\nSigned-off-by: x"' 'without DCO sign-off'

section "each commit needs its own sign-off"
expect_dco block 'git commit -s -m a && git commit -m b' 'without DCO sign-off' # was allowed on main: one -s signed every commit
expect_dco block 'git commit -s -m a && git commit -m b' 'each needs its own sign-off'
expect_dco block 'git commit -m a; git commit -s -m b' 'without DCO sign-off' # was allowed on main: one -s signed every commit
expect_dco block $'git commit -s -m a\ngit commit -m b' 'without DCO sign-off' # was allowed on main: one -s signed every commit
expect_dco block 'git commit -s -m a || git commit -m b' 'without DCO sign-off' # was allowed on main: one -s signed every commit
expect_dco block 'git commit -s -m a | git commit -m b' 'without DCO sign-off' # was allowed on main: one -s signed every commit
expect_dco block 'git commit -s -m a & git commit -m b' 'without DCO sign-off' # was allowed on main: one -s signed every commit
expect_dco block 'git commit -s -m a; git commit -s -m b; git commit -m c' 'without DCO sign-off' # was allowed on main: one -s signed every commit
expect_dco block 'git -C . commit -s -m a && git -C . commit -m b' 'without DCO sign-off' # was allowed on main: one -s signed every commit
expect_dco block $'git commit -s -m a;\\\ngit commit -m b' 'without DCO sign-off' # was allowed on main: one -s signed every commit
expect_dco allow 'git commit -m "fix a; b" -s'
expect_dco allow 'git commit -s -m "say git commit twice"'
expect_dco allow $'git commit -m "x\n\nSigned-off-by: A B <a@b.c>"'
expect_dco allow 'git add -A && git commit -s -m x'
expect_dco allow 'git commit -s -m a && git commit -s -m b'
expect_dco allow 'git commit -s -m a && git commit --signoff -m b'
expect_dco allow $'git commit -m "a\001b" -s'
expect_dco block $'git commit -m x --sign\001off' 'without DCO sign-off'
expect_dco block $'git commit -m "x -\001s y"' 'without DCO sign-off'
expect_dco block $'git commit -m "x" -m "Signed-\001off-by: A B <a@b.c>"' 'without DCO sign-off'
expect_dco allow $'git commit -s -m a && git commit -m "$(cat <<\'EOF\'\nb\n\nSigned-off-by: A B <a@b.c>\nEOF\n)"'
expect_dco block 'git commit -s -m "x; git commit later"' 'without DCO sign-off' # known false block: a commit start inside the message
expect_dco block 'git commit -s -m a && echo "then; git commit again"' 'without DCO sign-off' # known false block: a commit start inside another command's text
expect_dco allow 'git commit -s -m a && time git commit -m b' # known false negative: a prefix word hides the second commit
expect_dco allow 'git commit -m a && grep -s x f' # known false negative: a later command's -s counts
expect_dco allow 'git commit -s -m a && git -C . commit -m b' # known false negative: the original decides, and git -C . commit is not a start there
expect_dco allow 'git commit -s -m a && GIT_AUTHOR_NAME=x git commit -m b' # known false negative: a VAR=value prefix hides the second commit
expect_dco allow 'git commit -s -m a && (git commit -m b)' # known false negative: a subshell paren hides the second commit
expect_dco allow 'git commit -m a && echo "Signed-off-by: A B <a@b.c>"' # known false negative: a later command's trailer counts
expect_dco block $'git commit -m "a\n\nSigned-off-by: A B <a@b.c>" && git commit -m b' 'without DCO sign-off'
expect_dco block 'git add -s f && git commit -m x' 'without DCO sign-off'
expect_dco block 'git commit -s -m a && git commit -m b && git commit -s -m c' 'without DCO sign-off'
expect_dco allow 'git commit -s -m a && git commit -s -m b && git commit -s -m c'
expect_dco block 'git commit -s -m a;git commit -m b' 'without DCO sign-off'
expect_dco allow 'git commit -m a -s; git commit -m b -s'
expect_dco allow 'git commit -m a -s&& git commit -m b --signoff'
expect_dco allow 'git commit -m a -sm x| git commit -m b -s'
expect_dco allow 'git commit -m a -s; git push' # was blocked on main: -s; did not count as a flag
expect_dco block 'git commit -m a -s; git commit -m b' 'without DCO sign-off'
expect_dco block 'git commit -m a --signoff-x; git commit -s -m b' 'without DCO sign-off'
expect_dco block 'git commit -s -m a |& git commit -m b' 'without DCO sign-off'
expect_dco block $'git commit -s -m a && git commit -s -m "b\n\nGenerated with Claude Code"' 'AI-attribution'
run_hook check-dco.sh "$(payload - 'git commit -m x')"
case "$HOOK_ERR" in *"several commits"*) HOOK_RC=99 ;; esac
check 'single unsigned commit: no several-commits line' block 'without DCO sign-off'
MANY=""
for _ in $(seq 1000); do MANY="$MANY git commit -s -m x;"; done
expect_dco block "$MANY git commit -m y" 'without DCO sign-off'
expect_dco allow "$MANY"
BIG="$(printf '%0200000d' 0)"
expect_dco allow "echo $BIG; git commit -s -m x"
expect_dco block "echo $BIG; git commit -m x" 'without DCO sign-off'

section "sign-off hidden in a global option value"
expect_dco block "git -c core.pager='less -s' commit -m x" 'without DCO sign-off'
expect_dco block 'git -c alias.z=--signoff commit -m x' 'without DCO sign-off'
expect_dco block 'git -c alias.z=--no-edit commit -m x' 'without DCO sign-off' # was allowed on main: a flag from a stripped copy counted for the original
expect_dco block 'git -c x=y -s commit -m x' 'without DCO sign-off' # was allowed on main: a flag from a stripped copy counted for the original
expect_dco block 'git -C -s commit -m x' 'without DCO sign-off' # was allowed on main: a flag from a stripped copy counted for the original

section "line continuations"
expect_dco block $'git \\\ncommit -m x' 'without DCO sign-off' # was allowed on main: a line continuation hid the commit
expect_dco allow $'git commit -s\\\n  -m x' # was blocked on main: the continuation hid the flag
expect_dco block $'git com\\\nmit -m x' 'without DCO sign-off' # was allowed on main: a continuation inside a word hid the commit
expect_dco block $'git commit -m x\\\n-s' 'without DCO sign-off' # was allowed on main: -s on the next line counted, but bash glues it into the message (-m x-s)
expect_dco block $'echo a\\\\\ngit commit -m x' 'without DCO sign-off'

section "multi-line messages and trailers"
expect_dco allow $'git commit -s -m "$(cat <<\'EOF\'\nfeat: x; y \\| z\n\nSigned-off-by: A B <a@b.c>\nEOF\n)"'
expect_dco allow $'git commit -m "$(cat <<\'EOF\'\nfeat: x; y \\| z\n\nSigned-off-by: A B <a@b.c>\nEOF\n)"'

section "AI attribution"
expect_dco block $'git -C . commit -s -m "x\n\nCo-Authored-By: Claude <noreply@anthropic.com>"' 'AI-attribution'
expect_dco block $'git commit -s -m "x\n\nGenerated with Claude Code"' 'AI-attribution'
expect_dco block $'git commit -s -m "x\n\nGenerated  with Claude Code"' 'AI-attribution' # was allowed on main: a double space hid the banner
expect_dco block $'git commit -s -m "x\n\nCo-Authored-By: Copilot <x@y.z>"' 'AI-attribution'
expect_dco block $'git commit -s -m "x\n\nCo-Authored-By: ChatGPT <x@y.z>"' 'AI-attribution'
expect_dco block $'git commit -s -m "x\n\nCo-Authored-By: GPT <x@y.z>"' 'AI-attribution'
expect_dco block $'git commit -s -m "x\n\nGenerated by Copilot"' 'AI-attribution'
expect_dco block $'git commit -s -m "x\n\n🤖 Generated with [Tool](https://x.y)"' 'AI-attribution'
expect_dco block $'git commit -s -m "x\n\nco-authored-by: claude <x@y.z>"' 'AI-attribution'

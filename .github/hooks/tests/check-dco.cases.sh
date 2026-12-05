# Cases for check-dco.sh. Sourced by run.sh.
#   expect_dco <block|allow> <command> [stderr-substring]
# A trailing "# main: X; task N makes it Y" marks a case a later hardening task
# changes.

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
expect_dco allow ''
expect_dco allow 'git commit -s -m "docs: explain git -C . commit"'
expect_dco allow 'git commit -m "see git -C" -s -m "more"'
expect_dco allow 'git commit --amend --no-edit'
expect_dco block 'git --help commit' 'without DCO sign-off' # a known false positive; leave it

section "sign-off hidden in a global option value"
expect_dco block "git -c core.pager='less -s' commit -m x" 'without DCO sign-off'
expect_dco block 'git -c alias.z=--signoff commit -m x' 'without DCO sign-off'
expect_dco block 'git -c alias.z=--no-edit commit -m x' 'without DCO sign-off' # was allowed on main: a flag from a stripped copy counted for the original
expect_dco block 'git -c x=y -s commit -m x' 'without DCO sign-off' # was allowed on main: a flag from a stripped copy counted for the original
expect_dco block 'git -C -s commit -m x' 'without DCO sign-off' # was allowed on main: a flag from a stripped copy counted for the original

section "line continuations"
expect_dco block $'git \\\ncommit -m x' 'without DCO sign-off' # was allowed on main: a line continuation hid the commit
expect_dco allow $'git commit -s\\\n  -m x' # was blocked on main: the continuation hid the flag

section "multi-line messages and trailers"
expect_dco allow $'git commit -s -m "$(cat <<\'EOF\'\nfeat: x; y \\| z\n\nSigned-off-by: A B <a@b.c>\nEOF\n)"'
expect_dco allow $'git commit -m "$(cat <<\'EOF\'\nfeat: x; y \\| z\n\nSigned-off-by: A B <a@b.c>\nEOF\n)"'

section "AI attribution"
expect_dco block $'git -C . commit -s -m "x\n\nCo-Authored-By: Claude <noreply@anthropic.com>"' 'AI-attribution'
expect_dco block $'git commit -s -m "x\n\nGenerated with Claude Code"' 'AI-attribution'
expect_dco block $'git commit -s -m "x\n\nGenerated  with Claude Code"' 'AI-attribution' # was allowed on main: a double space hid the banner

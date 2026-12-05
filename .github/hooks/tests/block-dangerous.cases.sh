# Cases for block-dangerous.sh. Sourced by run.sh.
#   expect_dangerous <block|ask|allow> <mode|-> <command> [stderr-substring]
# A trailing "# main: X; task N makes it Y" marks a case a later hardening task
# changes. Dangerous strings live here, as data; never put them on a command line.

section "branch force-delete: modes"
expect_dangerous ask auto 'git branch -D foo'
expect_dangerous ask default 'git branch -D foo bar'
expect_dangerous ask auto 'git branch --delete --force foo'
expect_dangerous block bypassPermissions 'git branch -D foo' 'permission_mode=bypassPermissions'
expect_dangerous block dontAsk 'git branch -D foo' 'permission_mode=dontAsk'
expect_dangerous block acceptEdits 'git branch -D foo' 'permission_mode=acceptEdits'
expect_dangerous block - 'git branch -D foo' 'permission_mode=unset'
expect_dangerous block auto 'git branch -D foo && npm publish' 'npm publish'
expect_dangerous block bypassPermissions 'git status && git branch -D old' 'git branch -D'

section "branch force-delete: flag forms"
expect_dangerous ask auto 'git branch -df foo'
expect_dangerous ask auto 'git branch -fd foo'
expect_dangerous ask auto 'git branch -d -f foo'
expect_dangerous ask auto 'git branch --delete -f foo'
expect_dangerous ask auto 'git branch -f --delete foo'
expect_dangerous block bypassPermissions 'git branch -df foo' 'git branch --delete --force'
expect_dangerous ask auto 'git status && git branch -df old'
expect_dangerous ask auto 'git branch -D old; ls'

section "branch: not a force-delete"
expect_dangerous allow auto 'git branch -f foo main'
expect_dangerous allow auto 'git branch --delete foo'
expect_dangerous allow auto 'git branch -d foo'
expect_dangerous allow acceptEdits 'git branch --show-current && test -d dist && test -f package.json'
expect_dangerous allow auto 'git branch -d old && git add -f dist/x'
expect_dangerous allow auto 'git branch -f main origin/main && git branch -d old'
expect_dangerous allow auto 'git status'

section "git global options"
expect_dangerous block auto 'git -C . push --force fork x' 'git push --force'
expect_dangerous block auto 'git -C "my dir" push --force fork x' 'git push --force'
expect_dangerous block auto 'git -c user.name="A B" push --force fork x' 'git push --force'
expect_dangerous block auto 'git --no-pager -C /tmp/x reset --hard' 'git reset --hard'
expect_dangerous block auto 'git --git-dir=.git clean -fd' 'git clean -f'
expect_dangerous block auto 'git --work-tree /tmp/x restore .' 'git restore'
expect_dangerous ask auto 'git -C . branch -D old'
expect_dangerous block bypassPermissions 'git -C . branch -df old' 'git branch --delete --force'
expect_dangerous block auto 'git -C . commit -n -s -m x' 'git commit -n'
expect_dangerous allow auto 'git -C . status'
expect_dangerous allow auto 'git -C . push fork x'
expect_dangerous allow auto 'git -C . branch -d old'
expect_dangerous allow auto 'git --version'
expect_dangerous block auto 'git -c a=b -C . push --force fork x' 'git push --force'
expect_dangerous block auto 'git -C a -C b push --force fork x' 'git push --force'
expect_dangerous block auto 'git -C a -c x=y reset --hard' 'git reset --hard'
expect_dangerous block auto 'git --attr-source HEAD push --force fork x' 'git push --force'
expect_dangerous allow auto 'git -c core.pager="less -FRX" log'
expect_dangerous allow auto 'git --no-pager log -n 5'

section "quotes that look like options"
expect_dangerous block auto 'grep -n "use git -C" f.sh && git push --force fork "main"' 'git push --force'
expect_dangerous block auto 'grep -n "use git --no-pager" f.sh && rm -rf "$HOME/foo"' 'rm -rf'
expect_dangerous block auto 'grep -n "use git -C" f.sh && npm publish' 'npm publish'

section "push"
expect_dangerous block auto 'git push --force fork x' 'git push --force'
expect_dangerous block auto 'git  push --force x' 'git push --force'
expect_dangerous block auto $'git push \\\n--force origin main' 'git push --force'
expect_dangerous allow auto 'git push origin main'
expect_dangerous allow auto 'git  status'
expect_dangerous allow auto ''
expect_dangerous allow auto "git -c core.pager='less -n -F' commit -s -m ok" # was blocked on main: the joined copies mixed the option value into the commit check
expect_dangerous allow auto "git -c core.pager='less --force -R' push origin main" # was blocked on main: the joined copies mixed the option value into the push check
expect_dangerous allow auto "git -c x='a +b' push origin main" # was blocked on main: the joined copies mixed the option value into the push check
expect_dangerous allow auto 'git -C . -f push origin main' # was blocked on main: the joined copies mixed the original's -f into the push check
expect_dangerous ask auto 'git branch -D a && git -C . branch -D b'

section "spacing, tabs and line continuations"
expect_dangerous block auto 'git  reset --hard' 'git reset --hard' # was allowed on main: extra spaces hid the command
expect_dangerous block auto 'git reset  --hard' 'git reset --hard'
expect_dangerous block auto 'git -C .  reset --hard' 'git reset --hard' # was allowed on main: extra spaces hid the command
expect_dangerous block auto $'git\treset --hard' 'git reset --hard' # was allowed on main: a tab hid the command
expect_dangerous block auto $'git \\\nreset --hard' 'git reset --hard' # was allowed on main: a line continuation hid the command
expect_dangerous block auto 'npm  publish' 'npm publish' # was allowed on main: extra spaces hid the command
expect_dangerous block auto 'git restore  .' 'git restore' # was allowed on main: extra spaces hid the command
expect_dangerous block auto 'git checkout  .' 'git checkout' # was allowed on main: extra spaces hid the command
expect_dangerous block auto 'git branch -D old && git  reset --hard' 'git reset --hard' # was an ask on main: extra spaces hid the reset

section "rm -rf"
expect_dangerous allow auto 'rm -rf dist && rm -rf node_modules'
expect_dangerous allow auto 'rm -rf dist; rm x'
expect_dangerous allow auto 'rm  -rf  dist'
expect_dangerous block auto 'rm -rf src && rm -rf dist' 'rm -rf' # was allowed on main: only the last rm on a line was inspected
expect_dangerous block auto 'rm -rf ~/foo; rm x' 'rm -rf' # was allowed on main: only the last rm on a line was inspected
expect_dangerous block auto 'rm -rf / && echo rm x' 'rm -rf' # was allowed on main: only the last rm on a line was inspected
expect_dangerous block auto 'foo;rm -rf /' 'rm -rf with absolute path' # was allowed on main: rm after ; was not seen as a word
expect_dangerous block auto 'rm "a;b" -rf src' 'rm -rf'
expect_dangerous block auto $'rm \\\n-rf src' 'rm -rf'
expect_dangerous block auto $'rm -rf ~/foo \\\n&& rm x' 'rm -rf'
expect_dangerous block auto $'rm -rf dist\nrm x' 'rm -rf'
expect_dangerous block auto $'rm -rf dist\necho done' 'rm -rf'
expect_dangerous allow auto $'rm -rf dist \\\nnode_modules' # was blocked on main: the continuation was read as an rm target
expect_dangerous block auto 'rm -rf src || rm -rf dist' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf / &' 'rm -rf with absolute path'
expect_dangerous block auto 'ls | rm -rf src; rm x' 'rm -rf outside build directories'
expect_dangerous allow auto 'rm -rf dist || rm -rf node_modules'

section "git reset --hard in either order"
expect_dangerous block auto 'echo --hard | xargs git reset' 'git reset --hard' # was allowed by the per-copy check: --hard came before git reset
expect_dangerous block auto 'echo --hard; git reset HEAD~1' 'git reset --hard' # blocked on main, which joined the copies

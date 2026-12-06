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
expect_dangerous block auto 'grep -n "use git --no-pager" f.sh && rm -rf "$HOME/foo"' 'rm -rf outside build directories'
expect_dangerous block auto 'grep -n "use git -C" f.sh && npm publish' 'npm publish'

section "unbalanced quote in a global option value"
expect_dangerous block auto 'git -c "a push --force fork x' 'git push --force' # only the plain-word stripped copy sees the push

section "push"
expect_dangerous block auto 'git push --force fork x' 'git push --force'
expect_dangerous block auto 'git  push --force x' 'git push --force'
expect_dangerous block auto $'git push \\\n--force origin main' 'git push --force'
expect_dangerous allow auto 'git push origin main'
expect_dangerous block auto 'git push -f origin x' 'git push -f'
expect_dangerous block auto 'git push -fu origin x' 'git push -f'
expect_dangerous block auto 'git push -uf origin x' 'git push -f'
expect_dangerous block auto 'git push origin +main:main' 'force refspec'
expect_dangerous block auto 'git push --force-with-lease origin x' 'git push --force'
expect_dangerous allow auto 'git push -u origin main'
expect_dangerous allow auto 'git push origin a+b'
expect_dangerous block auto 'git commit --no-verify -s -m x' 'git commit --no-verify'
expect_dangerous block auto 'git commit -nm x -s' 'git commit -n'
expect_dangerous block auto 'git commit --no-verify=1 -s -m x' 'git commit --no-verify'
expect_dangerous block auto 'git clean --force' 'git clean --force'
expect_dangerous block auto 'git clean -fdx' 'git clean -f'
expect_dangerous block auto 'git checkout -- src' 'git checkout'
expect_dangerous block auto 'git restore -- src' 'git restore'
expect_dangerous allow auto 'git  status'
expect_dangerous block auto '' 'no command in the hook payload' # was allowed on main: an empty command is never a real Bash call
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
expect_dangerous block auto 'rm -rf src && rm -rf dist' 'rm -rf outside build directories' # was allowed on main: only the last rm on a line was inspected
expect_dangerous block auto 'rm -rf ~/foo; rm x' 'rm -rf with absolute path' # was allowed on main: only the last rm on a line was inspected
expect_dangerous block auto 'rm -rf / && echo rm x' 'rm -rf with absolute path' # was allowed on main: only the last rm on a line was inspected
expect_dangerous block auto 'foo;rm -rf /' 'rm -rf with absolute path' # was allowed on main: rm after ; was not seen as a word
expect_dangerous block auto 'rm "a;b" -rf src' 'rm -rf outside build directories'
expect_dangerous block auto $'rm \\\n-rf src' 'rm -rf outside build directories'
expect_dangerous block auto $'rm -rf ~/foo \\\n&& rm x' 'rm -rf with absolute path'
expect_dangerous allow auto $'rm -rf dist\nrm x' # was blocked on main: -rf from one line counted for the next line's rm
expect_dangerous block auto $'rm -rf dist\nrm -rf x' 'rm -rf outside build directories'
expect_dangerous allow auto $'rm -rf dist\necho done' # was blocked on main: a later line's words were read as rm arguments
expect_dangerous allow auto $'rm -rf dist \\\nnode_modules' # was blocked on main: the continuation was read as an rm target
expect_dangerous block auto $'rm -rf build\\\nout' 'rm -rf outside build directories' # was allowed on main: the continuation was read as a space, so the path split into two build directories
expect_dangerous block auto $'rm -rf dist\\\ndist' 'rm -rf outside build directories' # was allowed on main: the continuation was read as a space, so the path split into two build directories
expect_dangerous block auto $'git re\\\nset --hard' 'git reset --hard' # was allowed on main: a continuation inside a word hid the command
expect_dangerous block auto $'rm -r\\\nf /' 'rm -rf with absolute path' # was allowed on main: a continuation inside a flag hid it
expect_dangerous block auto $'npm pub\\\nlish' 'npm publish' # was allowed on main: a continuation inside a word hid the command
expect_dangerous block auto $'echo a\\\\\ngit push --force x' 'git push --force'
expect_dangerous allow auto $'git status \\\n--short'
expect_dangerous block auto 'rm -rf src || rm -rf dist' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf / &' 'rm -rf with absolute path'
expect_dangerous block auto 'ls | rm -rf src; rm x' 'rm -rf outside build directories'
expect_dangerous allow auto 'rm -rf dist || rm -rf node_modules'
expect_dangerous block auto 'rm -rf dist/../..' 'rm -rf with parent traversal'
expect_dangerous block auto 'rm -rf node_modules/../src' 'rm -rf with parent traversal'
expect_dangerous block auto 'rm --recursive --force src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -r -f src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -Rf src' 'rm -rf outside build directories'
expect_dangerous allow auto 'rm -r src'

section "rm -rf of SDD scratch asks"
expect_dangerous ask auto 'rm -rf .superpowers/sdd/2026-12-05-plan' # was blocked on main: only build directories were exempt
expect_dangerous ask default 'rm -rf .superpowers/sdd/2026-12-05-plan/'
expect_dangerous ask auto 'rm -rf .superpowers/sdd/a .superpowers/sdd/b'
expect_dangerous ask auto 'rm -rf dist .superpowers/sdd/a'
expect_dangerous block bypassPermissions 'rm -rf .superpowers/sdd/a' 'permission_mode=bypassPermissions'
expect_dangerous block acceptEdits 'rm -rf .superpowers/sdd/a' 'permission_mode=acceptEdits'
expect_dangerous block - 'rm -rf .superpowers/sdd/a' 'permission_mode=unset'
expect_dangerous block auto 'rm -rf .superpowers/sdd' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf .superpowers/sdd/' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf .superpowers/sdd//' 'one plain plan name'
expect_dangerous block auto 'rm -rf .superpowers' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf .superpowers/sdd/../../src' 'rm -rf with parent traversal'
expect_dangerous block auto 'rm -rf /x/.superpowers/sdd/a' 'rm -rf with absolute path'
expect_dangerous block auto 'rm -rf .superpowers/sdd/a src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf .superpowers/sdd/a && npm publish' 'npm publish'
expect_dangerous block auto 'rm -rf x/.superpowers/sdd/a' 'rm -rf outside build directories'
expect_dangerous allow auto 'rm -r .superpowers/sdd/a'
expect_dangerous ask auto 'rm -fr .superpowers/sdd/a'
expect_dangerous ask auto 'rm --recursive --force .superpowers/sdd/a'
expect_dangerous ask auto 'rm .superpowers/sdd/a -rf'
expect_dangerous ask auto 'ls; rm -rf .superpowers/sdd/a'
expect_dangerous block dontAsk 'ls; rm -rf .superpowers/sdd/a' 'permission_mode=dontAsk'
expect_dangerous block auto 'rm -rf ./.superpowers/sdd/a' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf ".superpowers/sdd/a"' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf .superpowers/sdd/*' 'one plain plan name'
expect_dangerous block auto 'rm -rf .superpowers/sdd/*/' 'one plain plan name'
expect_dangerous block auto 'rm -rf .superpowers/sdd/a*' 'one plain plan name'
expect_dangerous block auto 'rm -rf .superpowers/sdd/?' 'one plain plan name'
expect_dangerous block auto 'rm -rf .superpowers/sdd/[a-z]*' 'one plain plan name'
expect_dangerous block auto 'rm -rf .superpowers/sdd/.' 'one plain plan name'
expect_dangerous block auto 'rm -rf .superpowers/sdd/.*' 'parent traversal'
expect_dangerous block auto 'rm -rf .superpowers/sdd/.x' 'one plain plan name'
expect_dangerous block auto 'rm -rf .superpowers/sdd/$X' 'one plain plan name'
expect_dangerous block auto 'rm -rf .superpowers/sdd/$(echo)' 'one plain plan name'
expect_dangerous block auto 'rm -rf .superpowers/sdd/`pwd`' 'one plain plan name'
expect_dangerous block auto 'rm -rf .superpowers/sdd/~' 'one plain plan name'
expect_dangerous block auto 'rm -rf .superpowers/sdd/a/b' 'one plain plan name'
expect_dangerous block auto 'rm -rf .superpowers/sdd/a//' 'one plain plan name'
expect_dangerous block auto 'rm -rf .superpowers/sdd/a/*' 'one plain plan name'

section "rm -rf: a dot glob may match .."
expect_dangerous block auto 'rm -rf node_modules/.?/*' 'parent traversal'
expect_dangerous block auto 'rm -rf dist/.*/src' 'parent traversal'
expect_dangerous block auto 'rm -rf tmp/.[.]/x' 'parent traversal'
expect_dangerous block auto 'rm -rf dist/.*' 'parent traversal'
expect_dangerous block auto 'rm -rf .?' 'parent traversal'
expect_dangerous block auto 'rm -rf .superpowers/sdd/.?' 'parent traversal'
expect_dangerous allow auto 'rm -rf dist/*'
expect_dangerous allow auto 'rm -rf node_modules/.cache'
expect_dangerous allow auto 'rm -rf dist/a.*'

section "rm -rf: a chained command is not an rm argument"
expect_dangerous allow auto 'rm -rf dist && ls -A x' # was blocked on main: the words after && were read as rm arguments
expect_dangerous allow auto 'rm -rf dist; ls' # was blocked on main: the words after ; were read as rm arguments
expect_dangerous allow auto 'rm -rf dist || echo failed' # was blocked on main: the words after || were read as rm arguments
expect_dangerous allow auto 'rm -rf dist | cat' # was blocked on main: the words after | were read as rm arguments
expect_dangerous allow auto 'rm -rf dist & wait' # was blocked on main: the words after & were read as rm arguments
expect_dangerous allow auto 'rm -rf dist&&ls' # was blocked on main: the words after && were read as rm arguments
expect_dangerous allow auto 'rm -rf dist && echo "rm -rf /"' # was blocked on main: the words after && were read as rm arguments
expect_dangerous ask auto 'rm -rf .superpowers/sdd/p && ls' # was blocked on main: the words after && were read as rm arguments
expect_dangerous block auto 'rm -rf dist && ls; rm -rf src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist \; src' 'rm -rf outside build directories'
expect_dangerous block auto $'rm -rf dist \';\' src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist ";" src' 'rm -rf outside build directories'
expect_dangerous block auto $'rm -rf dist $\'\\\';\' src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist "a\";" src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist $(echo ;) src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist `echo ;` src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist &>/dev/null src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist &>>log src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist 2>&1 src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist <&0 src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist >| log src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist # ; src' 'rm -rf outside build directories'

section "rm -rf: quoted, escaped or expanded traversal"
expect_dangerous block auto 'rm -rf dist/.""./x' 'parent traversal' # was allowed on main: quotes hid ..
expect_dangerous block auto $'rm -rf dist/.\'\'./x' 'parent traversal' # was allowed on main: quotes hid ..
expect_dangerous block auto 'rm -rf dist/\.\./x' 'parent traversal' # was allowed on main: backslashes hid ..
expect_dangerous block auto 'rm -rf node_modules/\.?/x' 'parent traversal' # was allowed on main: a backslash hid a dot glob
expect_dangerous block auto 'rm -rf node_modules/"."?/x' 'parent traversal' # was allowed on main: quotes hid a dot glob
expect_dangerous block auto $'rm -rf node_modules/\'.\'*/x' 'parent traversal' # was allowed on main: quotes hid a dot glob
expect_dangerous block auto 'rm -rf dist/$X' 'expansion' # was allowed on main: the hook can't see what it expands to
expect_dangerous block auto 'rm -rf dist/$(pwd)' 'expansion' # was allowed on main: the hook can't see what it expands to
expect_dangerous block auto 'rm -rf dist/`pwd`' 'expansion' # was allowed on main: the hook can't see what it expands to
expect_dangerous block auto $'rm -rf dist/$\'\\x2e\\x2e\'/x' 'expansion' # was allowed on main: the hook can't see what it expands to
expect_dangerous block auto 'rm -rf dist/.{.,x}' 'brace expansion' # was allowed on main: brace expansion builds ..
expect_dangerous block auto 'rm -rf dist/{.,}.' 'brace expansion' # was allowed on main: brace expansion builds ..
expect_dangerous block auto 'rm -rf dist/{a,b}' 'brace expansion' # was allowed on main: the hook doesn't expand braces
expect_dangerous allow auto 'rm -rf dist/a.b'
expect_dangerous allow auto 'rm -rf node_modules/.cache'
expect_dangerous block auto 'rm -rf dist <<< x src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist <<<x ; src' 'rm -rf outside build directories'
expect_dangerous block auto $'rm -rf dist \'\n\' src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist ${x:-;} src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist {a,src}' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist (src)' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist >&2 src' 'rm -rf outside build directories'
expect_dangerous block auto $'rm -rf dist\tsrc' 'rm -rf outside build directories'
expect_dangerous allow auto 'rm -rf dist |& ls'
expect_dangerous block auto $'rm \'\n\' -rf src' 'rm -rf outside build directories'
expect_dangerous block auto $'rm \'\n\' --recursive --force /' 'Refusing: rm -rf'
expect_dangerous block auto $'rm -rf dist/"\n" src' 'rm -rf outside build directories'
expect_dangerous block auto $'rm -rf dist $\'\n\' src' 'rm -rf outside build directories'
expect_dangerous block auto $'git -C . rm \'\n\' -rf src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm $[1&1] -rf src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm dist $[0|0] -rf ~' 'Refusing: rm -rf'
expect_dangerous block auto 'rm -rf -- dist -$[0|1] src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist "${x:-;}" src' 'rm -rf outside build directories'
expect_dangerous block auto $'rm -rf -- dist -$$\'\\\'\';\\\' src' 'rm -rf outside build directories'
expect_dangerous block auto $'rm -rf dist -$$\'\\\'\'|\\\' src' 'rm -rf outside build directories'
expect_dangerous block auto 'echo "x rm ;" -rf src' 'rm -rf outside build directories' # known false block: an rm inside quotes makes the hook judge every line whole
expect_dangerous block auto $'echo \'a\nb\'\nrm -rf dist && ls' 'rm -rf outside build directories' # known false block: a quote that spans lines makes the hook judge every line whole
expect_dangerous allow auto $'echo a\nrm -rf dist && ls\necho b'
expect_dangerous block auto 'rm -rf dist;rm -rf dist/\; src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist&&rm -rf dist/\; src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist|rm -rf dist/\; src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist &&rm -rf dist/";" src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist;rm "a;b" -rf src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm "a;b" -rf src && rm x' 'rm -rf outside build directories' # was allowed on main
expect_dangerous block auto 'rm -rf dist/"a;b" src # rm -rf dist ;' 'rm -rf outside build directories: src'
expect_dangerous block auto 'rm "a;b" -rf src ; rm x' 'rm -rf outside build directories' # was allowed on main
expect_dangerous block auto 'rm -rf dist; \rm -rf src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist && "rm" -rf src' 'rm -rf outside build directories'
expect_dangerous block auto $'rm -rf dist\n\\rm -rf src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist; /bin/rm -rf src' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist; sh -c "x; rm -rf src"' 'rm -rf outside build directories'
expect_dangerous block auto $'rm -rf dist && xargs rm -rf <<EOF\nsrc\nEOF' 'rm -rf outside build directories'
expect_dangerous block auto '\rm -rf src' 'rm -rf outside build directories' # was allowed on main: a backslash hid the rm
expect_dangerous block auto '/bin/rm -rf src' 'rm -rf outside build directories' # was allowed on main: a path hid the rm
expect_dangerous block auto "'rm' -rf src" 'rm -rf outside build directories' # was allowed on main: quotes hid the rm
expect_dangerous block auto 'rm -rf dist dist/\; src "rm"' 'rm -rf outside build directories'
expect_dangerous block auto "rm -rf dist src 'rm' \\rm" 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist |rm "rm" -rf env' 'rm -rf outside build directories'
expect_dangerous block auto 'rm -rf dist -$[0|1] rm echo' 'rm -rf outside build directories' # was allowed on main: a later rm argument hid the earlier ones
expect_dangerous block auto 'rm -rf dist -$[0|1] dist/x >|o rm $[0|0]' 'rm -rf outside build directories' # was allowed on main: a later rm argument hid the earlier ones
expect_dangerous allow auto '/bin/rm -rf dist && ls'
expect_dangerous allow auto 'rm -rf dist && command -v rm'
expect_dangerous allow auto 'npm run format && rm -rf dist'

section "git reset --hard in either order"
expect_dangerous block auto 'echo --hard | xargs git reset' 'git reset --hard' # was allowed by the per-copy check: --hard came before git reset
expect_dangerous block auto 'echo --hard; git reset HEAD~1' 'git reset --hard' # blocked on main, which joined the copies

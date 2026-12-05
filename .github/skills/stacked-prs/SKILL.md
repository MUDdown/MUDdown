---
name: stacked-prs
description: Use when a change is too large for one reviewable PR and splits into dependent layers (shared types → server → client, schema → API → UI), when the user mentions stacked PRs, a PR stack, `gh stack`, or "PR that depends on another PR", or when retargeting/rebasing PRs after a lower PR merges.
---

# Stacked Pull Requests

A **stack** is two or more PRs in the same repository where the bottom PR targets `main` (the *trunk*) and each higher PR targets the branch of the PR below it. Each PR shows only its own layer's diff, so reviewers review small pieces.

```text
feat/discord-render  -> PR #3 (base: feat/discord-proto)   <- top
feat/discord-proto   -> PR #2 (base: feat/shared-types)
feat/shared-types    -> PR #1 (base: main)                  <- bottom
```

References: <https://docs.github.com/en/pull-requests/get-started/about-stacked-prs>, `gh stack <command> --help` (checked against gh-stack 0.3.0).

## When to stack

Stack when the work splits into layers where each layer depends on the one below and is reviewable alone. In this monorepo the dependency graph usually dictates the order: `shared` → `parser` / `server` / `client` → `bridge` / `discord-bridge` → `apps/*`. Foundational changes (types in `packages/shared`, spec text in `packages/spec`) go at the bottom; consumers go above.

Start a new layer when the concern changes (types → server logic → client rendering → website docs) or when the current branch is already a full review's worth.

Spec changes (`packages/spec/SPECIFICATION.md`) for a new wire type or block belong in the bottom layer with the shared types. Run the `wiki-sync` subagent once the whole stack has merged, not per layer — except for Discord-bridge DM-session or `discord_rich_presence` changes, whose wiki updates AGENTS.md requires before they ship.

Don't stack for a single-package change that fits in one PR, or for independent changes (those are separate PRs off `main`, not a stack).

## Remote rule: stacks live on `origin`

GitHub stacks cannot span forks: every branch must be in `MUDdown/MUDdown`. So stack branches are pushed to `origin`, while every non-stacked PR still comes from a fork (see AGENTS.md, Pull Request Authoring). Before the first push, run `git remote -v` and confirm `origin` is `MUDdown/MUDdown`; ask the user once before that first push. If the push is rejected for lack of permission, stop and tell the user — don't fall back to the fork.

Pass `--remote origin` to every `gh stack` command that takes it (`push`, `submit`, `link`, `sync`, `rebase`) so nothing lands on a fork by accident. Of those, `push`, `submit`, `link` and `sync` push; `rebase` only fetches.

## Setup (once per machine)

```bash
gh extension install github/gh-stack       # if this fails, upgrade gh first
gh extension upgrade stack                 # later, to update
```

If `gh stack` reports that stacked PRs are not enabled for the repository, stop and tell the user: it is a repository or organization setting.

## Workflow A: build a stack from scratch

```bash
git fetch origin                           # main may be checked out in another worktree; don't switch to it
gh stack init feat/shared-types            # bottom branch, trunk = main
# ...edit packages/shared...
npx turbo run test                         # test the layer before committing it
git add packages/shared                    # stage only this layer's paths
git commit -s -m "feat(shared): add FooEnvelope type"

gh stack add feat/discord-proto            # new branch on top (run from the top branch)
# ...edit packages/discord-bridge...
npx turbo run test
git add packages/discord-bridge
git commit -s -m "feat(discord-bridge): handle FooEnvelope"

# /pr-review-toolkit:review-pr on each layer, bottom to top (see "Reviews")
gh stack push --remote origin              # first push of every branch (atomic)
gh stack submit --auto --open --remote origin  # open ready-for-review PRs, linked as a stack
gh stack view --json                       # branches, PR links, statuses
# /code-review:code-review <pr> for each PR, bottom to top
```

**Commit with `git commit -s`, then `gh stack add <branch>`.** Do not use `gh stack add -Am "..."` / `-um "..."`: those commit without the DCO `Signed-off-by:` trailer, and the `check-dco.sh` hook only inspects `git commit`, so the missing sign-off isn't caught until the DCO check fails on that layer's PR.

Without `--auto`, `gh stack submit` opens a full-screen editor an agent session can't drive. With `--auto`, new PRs get generated titles and are created as drafts unless you pass `--open`; ready-for-review is what `/code-review:code-review` needs, since it skips drafts. Fix titles and bodies afterwards with `gh pr edit`. Use `gh stack view --json` rather than the interactive view. Titles and bodies follow the normal PR rules: conventional-commit style titles, no AI-attribution footers.

## Reviews

AGENTS.md's "Review before and after opening a PR" rule applies to **every layer**, not just the bottom:

1. Before the first push, run `/pr-review-toolkit:review-pr` on each layer, bottom to top, scoped to that layer's own diff (`<parent-branch>..<branch>`) so lower layers aren't re-reviewed. Fix findings on the layer that introduced them, then `gh stack rebase --upstack` — nothing is pushed yet, so this needs no force push.
2. After the PRs are open and ready for review, run `/code-review:code-review <pr>` on each, bottom to top. Fixes go through "Updating a lower layer" below.

## Workflow B: link branches that already exist

When the branches are already written (each based on the one below), track them locally, push them to `origin`, and link them, bottom to top:

```bash
git fetch origin
gh stack init feat/shared-types feat/discord-proto feat/discord-render   # local tracking, bottom to top
gh stack rebase --remote origin            # make sure the bottom sits on current main
# /pr-review-toolkit:review-pr on each layer, bottom to top (see "Reviews")
gh pr list --repo MUDdown/MUDdown --state open --head feat/shared-types   # per branch; any hit: see below before pushing
git push -u origin feat/shared-types feat/discord-proto feat/discord-render
# If the rebase rewrote branches that already exist on origin, the push above is
# rejected. Ask the user, then push with per-branch --force-with-lease instead:
#   gh stack push --remote origin
gh stack link --open --remote origin feat/shared-types feat/discord-proto feat/discord-render
gh stack view --json
# /code-review:code-review <pr> for each PR, bottom to top
```

`link` accepts branch names, PR numbers, or PR URLs. It creates missing PRs (`--open` makes new and existing PRs ready for review) and fixes the base of existing PRs to match the chain. `link` does no local tracking — the `gh stack init <branches...>` step is what lets `gh stack checkout` / `rebase --upstack` work on these branches later.

A branch that already has an open PR from a fork can't join the stack with that PR. `link` would open a second PR for the same change. So check every branch with `gh pr list` before the push. If any branch has an open fork PR, **stop and ask the user** before pushing or linking. The stack replaces that PR with a new one from the `origin` branch, and the old PR keeps its review history. If the user approves, push and `link`. Then close the fork PR with a comment that links its replacement. If they decline, don't push or link that branch. Either way, leave the fork branch alone unless the user asks to delete it.

## Updating a lower layer (review feedback)

```bash
gh stack checkout feat/shared-types
# ...fix...
npx turbo run test                         # test the fix before committing it
git add packages/shared
git commit -s -m "fix(shared): address review"
gh stack rebase --upstack --remote origin  # replay the layers above onto the fix
# if the fix breaks consumers (e.g. a renamed shared type), fix each upper layer
# on its own branch, run the tests, commit with its own `git commit -s`, then
# rebase --upstack again
gh stack push --remote origin              # FORCE-PUSHES the rebased branches: ask the user first
gh stack top                               # return to the top branch
```

After a rebase, `gh stack push`, `gh stack sync` and `gh stack submit` push with `--force-with-lease`. `block-dangerous.sh` matches only literal `git` commands, so it never sees `gh stack`: the only gate is you. **Ask the user before each of them** whenever a rebase rewrote already-pushed commits, naming the branches. Re-check approvals afterwards; branch protection may dismiss them.

To reorder, drop, fold, or rename layers, use `gh stack modify` then `gh stack submit --remote origin` (ask first, as above, when it rewrites pushed branches). Never edit PR bases by hand in the GitHub UI.

## Merging

Merge only when the user asks, and only what they asked for.

- `gh stack merge <n>` merges PR `<n>` **and every unmerged PR below it** in one all-or-nothing operation. To merge only the bottom PR, pass the bottom PR. The PR you pass is the highest one that merges.
- A bare number is read as a **stack number first**, then as a PR number. Run `gh stack view --json` and check the number can't be mistaken for a stack number before passing it.
- With no argument in a non-interactive terminal (an agent session), `merge` merges the **whole stack** without prompting. Always pass the PR.
- Always pass `--squash`; without a method, `merge` reuses whatever method was used last.
- Add `--yes` only after the user has confirmed the exact list of PRs the merge covers: `gh stack merge <pr> --squash --yes`.
- Every merged PR still needs its approvals and passing checks; GitHub evaluates branch protection when the merge runs.

After a merge, clean up:

```bash
gh stack sync --prune --remote origin      # rebases the remaining layers and FORCE-PUSHES them: ask the user first.
                                           # --prune deletes local branches of merged PRs only.
```

## Common mistakes

| Mistake | Fix |
| ------- | --- |
| Pushing stack branches to a fork | Stacks must be on `origin`; push there and `gh stack link` |
| `gh stack add -Am` / `-um` | Commit with `git commit -s`, then `gh stack add <branch>` |
| `git add -A` in a layer | Stage only that layer's paths |
| Running `gh stack push` / `sync` / `submit` after a rebase without asking | They force-push; confirm with the user first |
| `gh stack merge` with no argument, or a bare number that is also a stack number | Pass the PR; check `gh stack view --json` first |
| Linking a branch that already has a fork PR without asking | Check `gh pr list --head <branch>` before pushing; ask, then `link`, then close the old PR with a pointer to the new one |
| `gh stack link` only, then `gh stack checkout` fails | Also run `gh stack init <branches...>` for local tracking |
| Editing a PR's base branch in the web UI | `gh stack modify` + `gh stack submit` |
| Fixing a lower layer on the top branch | `gh stack checkout <lower>`, fix there, `gh stack rebase --upstack` |
| Stacking independent changes | Independent work = separate PRs off `main` |
| Reviewing only the bottom layer, or running `/code-review:code-review` on drafts | Review every layer; open ready-for-review (`--open`) |

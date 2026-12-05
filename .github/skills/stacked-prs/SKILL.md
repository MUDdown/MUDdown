---
name: stacked-prs
description: Use when a change is too large for one reviewable PR and splits into dependent layers (shared types → server → client, schema → API → UI), when the user mentions stacked PRs, a PR stack, `gh stack`, or "PR that depends on another PR", or when retargeting/rebasing PRs after a lower PR merges.
---

# Stacked Pull Requests

A **stack** is two or more PRs in the same repository where the bottom PR targets `main` (the *trunk*) and each higher PR targets the branch of the PR below it. Each PR shows only its own layer's diff, so reviewers review small pieces; GitHub retargets the next PR to `main` automatically when a lower one merges.

```
feat/discord-render  -> PR #3 (base: feat/discord-proto)   <- top
feat/discord-proto   -> PR #2 (base: feat/shared-types)
feat/shared-types    -> PR #1 (base: main)                  <- bottom
```

Reference: <https://docs.github.com/en/pull-requests/get-started/about-stacked-prs>

## When to stack

Stack when the work splits into layers where each layer depends on the one below and is reviewable alone. In this monorepo the dependency graph usually dictates the order: `shared` → `parser` / `server` / `client` → `bridge` / `discord-bridge` → `apps/*`. Foundational changes (types in `packages/shared`, spec text in `packages/spec`) go at the bottom; consumers go above.

Start a new layer when the concern changes (types → server logic → client rendering → website docs) or when the current branch is already a full review's worth.

Spec changes (`packages/spec/SPECIFICATION.md`) for a new wire type or block belong in the bottom layer with the shared types. Run the `wiki-sync` subagent once the whole stack has merged, not per layer.

Don't stack for a single-package change that fits in one PR, or for independent changes (those are separate PRs off `main`, not a stack).

## Remote rule: stacks live on `origin`, not the fork

GitHub does not support cross-fork stacks — every branch must be in `MUDdown/MUDdown`. **For stacked PRs only**, push stack branches to `origin` (`MUDdown/MUDdown`). This is a maintainer-approved exception to the "push feature branches to `fork`" rule in the user's global instructions; every non-stacked PR still goes through `fork`. If a push to `origin` is rejected for lack of permission, stop and tell the user — don't fall back to the fork.

Always pass `--remote origin` to `gh stack` commands that push (`push`, `submit`, `link`, `sync`, `rebase`) so nothing lands on `fork` by accident.

## Setup (once per machine)

```bash
gh --version                               # need >= 2.90.0
gh extension install github/gh-stack
gh extension upgrade stack                 # later, to update
```

If a `gh stack` command exits with code 9, stacked PRs are not enabled for the repository — stop and tell the user; it is a repo setting only a maintainer can change.

## Workflow A: build a stack from scratch

```bash
git switch main && git pull origin main
gh stack init feat/shared-types            # bottom branch, trunk = main
# ...edit packages/shared...
npx turbo run test                         # test the layer before committing it
git add -A && git commit -s -m "feat(shared): add FooEnvelope type"

gh stack add feat/discord-proto            # new branch on top (run from the top branch)
# ...edit packages/discord-bridge...
npx turbo run test
git add -A && git commit -s -m "feat(discord-bridge): handle FooEnvelope"

# /pr-review-toolkit:review-pr on each layer's branch, bottom to top (see "Reviews" below)
gh stack push --remote origin              # push every branch atomically
gh stack submit --auto --open --remote origin  # open ready-for-review PRs, linked as a stack
gh stack view --json                       # branches, PR links, statuses
# /code-review:code-review <pr> for each PR, bottom to top
```

**Commit with `git commit -s`, then `gh stack add <branch>`.** Do not use `gh stack add -Am "..."` / `-um`: that commits without the DCO `Signed-off-by:` trailer, and the `check-dco.sh` hook only inspects `git commit`, so the missing sign-off won't be caught until CI fails on every PR above it.

Without `--auto`, `gh stack submit` opens a full-screen editor for titles/bodies that an agent session can't drive; `--auto` skips it and opens drafts with generated titles. `--open` makes them ready-for-review, which `/code-review:code-review` needs (it skips drafts); fix titles/bodies afterwards with `gh pr edit`. Likewise use `gh stack view --json` rather than the interactive view. Titles and bodies follow the normal PR rules: conventional-commit style titles, no AI-attribution footers.

## Reviews

The project's "Review before the first push" rule (AGENTS.md, Pull Request Authoring) applies to **every layer**, not just the bottom:

1. Before the first push, run `/pr-review-toolkit:review-pr` on each layer's branch, bottom to top. Fix findings on the layer that introduced them, then `gh stack rebase --upstack` (still local, so no force push).
2. After the PRs exist and are ready for review, run `/code-review:code-review <pr>` on each, bottom to top. Fixes go through "Updating a lower layer" below.

## Workflow B: link branches that already exist

When the branches are already written (each based on the one below), track them locally, push them to `origin`, and link them, bottom to top:

```bash
git fetch origin
gh stack init feat/shared-types feat/discord-proto feat/discord-render   # local tracking, bottom to top
gh stack rebase --remote origin            # make sure the bottom sits on current main
# /pr-review-toolkit:review-pr on each branch, bottom to top (see "Reviews")
git push -u origin feat/shared-types feat/discord-proto feat/discord-render
# If the rebase rewrote branches that already exist on origin, the push above is
# rejected. Ask the user, then push them with lease protection instead:
#   gh stack push --remote origin           # per-branch --force-with-lease
gh stack link --open --remote origin feat/shared-types feat/discord-proto feat/discord-render
gh stack view --json
# /code-review:code-review <pr> for each PR, bottom to top
```

`link` accepts branch names, PR numbers, or PR URLs. It creates missing PRs (`--open` makes them ready-for-review, which `/code-review:code-review` needs) and fixes the base of existing PRs to match the chain. `link` alone does no local tracking — the `gh stack init <branches...>` step is what lets `gh stack checkout` / `rebase --upstack` work on these branches later.

If a branch already has an open PR from `fork`, fork PRs cannot join a stack. **Ask the user before closing it** (its review history stays on the closed PR); on approval, close it with a comment pointing at the replacement, and let `link` open a new PR from the `origin` branch. Leave the fork copy of the branch alone unless the user asks to delete it.

## Updating a lower layer (review feedback)

```bash
gh stack checkout feat/shared-types
# ...fix...
npx turbo run test                         # test the fix before committing it
git add -A && git commit -s -m "fix(shared): address review"
gh stack rebase --upstack --remote origin  # replay the layers above onto the fix
# if the fix breaks consumers (e.g. a renamed shared type), fix each upper layer
# on its own branch, run the tests, commit with its own `git commit -s`, then
# rebase --upstack again
gh stack push --remote origin
gh stack top
```

`gh stack push` after a rebase is a **force push** (`--force-with-lease`) to upstream branches. The `block-dangerous.sh` hook can't see it (it only inspects `git push`), so this is on you: **ask the user before each such push** whenever a rebase rewrote already-pushed commits. Same for `gh stack sync`, which rebases and pushes. Approvals survive a rebase when a layer's diff is unchanged.

To reorder, drop, fold, or rename layers, use `gh stack modify` then `gh stack submit --remote origin`. If the modification rewrites branches that are already pushed, `submit` force-pushes them: **ask the user before submitting**, as with `push` and `sync`. Never edit PR bases by hand in the GitHub UI.

## Merging

- Merge **bottom up**. Merging a mid-stack PR merges every unmerged PR below it too; merging the top PR merges the whole stack.
- Every PR below the one being merged needs approval and passing checks, and the stack must be linear. Branch protection and CI apply to every layer, not just the bottom PR.
- Use squash, per project convention, and only when the user asks to merge: `gh stack merge <pr-number> --squash`, where `<pr-number>` is the PR the user asked to merge up to. Always pass it — with no argument in a non-interactive terminal (as in an agent session), `merge` merges the **whole stack** without prompting. Confirm the scope with the user (which PRs that merges), then add `--yes`.
- After a merge, the next PR is retargeted to `main` automatically. Then clean up locally:

```bash
gh stack sync --prune --remote origin      # fast-forward main, rebase remaining layers, prune merged branches
```

If the server's "Rebase stack" button is offered, prefer local `gh stack rebase` — server-side rebase commits are unsigned.

## Common mistakes

| Mistake | Fix |
|---------|-----|
| Pushing stack branches to `fork` | Stacks must be on `origin`; push there and `gh stack link` |
| `gh stack add -Am` | Commit with `git commit -s`, then `gh stack add <branch>` |
| Running `gh stack push` after rebase without asking | It force-pushes; confirm with the user first |
| Closing an existing fork PR without asking | Ask first, then close with a pointer to the new stacked PR |
| `gh stack link` only, then `gh stack checkout` fails | Also run `gh stack init <branches...>` for local tracking |
| Editing a PR's base branch in the web UI | `gh stack modify` + `gh stack submit` |
| Fixing a lower layer on the top branch | `gh stack checkout <lower>`, fix there, `gh stack rebase --upstack` |
| Stacking independent changes | Independent work = separate PRs off `main` |
| Reviewing only the bottom layer, or opening drafts then running `/code-review:code-review` | Review every layer; open ready-for-review (`--open`) — the command skips drafts |

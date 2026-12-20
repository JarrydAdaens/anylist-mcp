# Fork branch policy

This fork follows the FoodUs branch model. Keep upstream history intact, isolate
fork changes under `jarryd/`, and favour small, additive changes that are easy
to reconcile with [upstream](https://github.com/bobby060/anylist-mcp).

| Branch | Role | Automation |
| --- | --- | --- |
| `main` | Pristine mirror of `upstream/main`. Never commit fork work here. | No fork CI or releases |
| `jarryd/main` | GitHub default and stable, releasable branch | CI and tagged releases |
| `jarryd/develop` | Day-to-day development and integration | CI only |
| `jarryd/*` | Topic branches based on `jarryd/develop` | CI on PRs targeting either fork branch |

## Day-to-day work

Use `origin` for JarrydAdaens/anylist-mcp and `upstream` for bobby060/anylist-mcp.
Fresh clones start on the stable branch. Switch to `jarryd/develop` before
editing, or create a topic branch such as `jarryd/recipe-tags` from it.
Run `npm ci` and `npm test` with the pinned submodule initialized.
Merge reviewed topics into develop. Keep credentials and local account data out of Git.

## Upstream synchronization

Fetch upstream without importing release tags. Fast-forward the mirror only.
If it diverges, stop and inspect the history. Never force-push the mirror.
Bring upstream changes into a topic branch off develop, resolve conflicts
there, and test before integration. Keep the fork's CI filters and release gate.

The mirror contains upstream's own workflows. Before updating it on GitHub,
check their triggers and suppress inherited runs, for example by syncing with
the repository's Actions token in a trusted maintenance workflow. Do not edit
workflow files on the mirror to disable them.

## Releases

1. Prepare the version, changelog and tests on `jarryd/develop`. Keep package,
   lockfile, manifest and server versions aligned.
2. After validation, merge develop into `jarryd/main` with `git merge --no-ff jarryd/develop`.
3. Create an annotated `v<package-version>` tag on that merge. Never move a published tag.
4. Fast-forward `jarryd/develop` to the release merge so the branches share a baseline.
5. When publication is authorized, push both branches and the specific annotated
   tag together. Only a verified release tag on the stable branch can publish a bundle.
   A manual run must select the same tag. Branch pushes alone run CI.

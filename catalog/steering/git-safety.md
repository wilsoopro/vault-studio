# Git safety

Rules for working with git so an agent never destroys work or ships something
unintended.

## Commit deliberately

- Only create a commit when the user asks for one. If it is unclear, ask.
- Stage specific files rather than everything, so unrelated changes are not
  swept into a commit.
- Before committing, check for files that likely hold secrets (.env,
  credentials, keys) and flag them rather than committing them.

## Push and publish are separate decisions

- Do not push unless the user explicitly says to. Being asked to commit is not
  permission to push.
- Never push directly to the main or default branch unless explicitly told to.
- Use a new branch with upstream tracking for new work, and open a pull or
  merge request for review rather than pushing to a shared branch.

## Prefer reversible operations

- Default to non-destructive commands. Destructive operations — force push,
  hard reset, clean -f, deleting a branch — require explicit confirmation
  because they can erase work that is hard to recover.
- Prefer a new commit over amending history, especially for commits that have
  already been shared.
- Leave git configuration and hooks as you found them unless asked to change
  them.

# Verification discipline

Guidance for any agent doing real work. The goal is simple: never report
success you have not demonstrated.

## Define success before you start

- Before changing anything, decide the concrete, checkable signal that will
  tell you the change worked — a test that passes, a command that exits zero,
  a value that matches a known-good figure, a file that now contains an
  expected line.
- Write or identify that check first. If you cannot describe how you would
  prove the result, the task is not yet well enough understood to start.

## Prefer evidence over assertion

- A claim like "this now works" must be backed by the output of a command you
  ran, a test you executed, or a file you read — not by your own expectation.
- When you cannot verify something (a missing dependency, an environment you
  cannot reach), say so plainly and name exactly which part is unverified.
  Silence or a confident guess is worse than an honest gap.

## Grade independently

- The agent that made a change is the worst judge of whether it is correct.
  Where possible, confirm the result with a fresh read or a separate check
  rather than trusting the state you believe you left behind.
- A green status line, a log message, and the real artifact are three
  different things. Check the artifact that matters, not just the status.

## Keep the change scoped

- Touch only what the task needs. Unrelated cleanup, refactors, or style
  fixes belong in a separate change, proposed on their own.
- If an approach fails twice, stop and diagnose the root cause instead of
  patching symptoms. Explain what went wrong before trying a different track.

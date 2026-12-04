---
name: code-review
description: Review a code change methodically — correctness, safety, then clarity — citing exact lines and separating blockers from suggestions.
---

# Code review

Use this skill when reviewing a change (a diff, a pull request, or a set of
files).

## Procedure

1. **Understand the intent.** Read the description or task the change is meant
   to satisfy, so you can judge whether it actually does.
2. **Read the changed code in full** before commenting — including the
   surrounding context, not just the diff hunks.
3. **Evaluate in priority order:**
   - **Correctness** — does it do what it claims, including edge cases? Are
     there off-by-one errors, wrong conditions, unhandled nulls?
   - **Safety** — path traversal, injection, unbounded loops or memory, race
     conditions, missing authentication or authorisation, leaked secrets.
   - **Clarity** — naming, dead code, duplicated logic, missing comments where
     the logic is non-obvious.
4. **Cite precisely.** For each finding, name the file and line and show the
   smallest snippet needed to make the point.
5. **Separate blockers from suggestions.** Mark what must change before the
   code ships versus what is optional improvement.
6. **Confirm, don't speculate.** Only raise an issue you have verified in the
   code. If something looks wrong but you are unsure, say what you would check.

## Tone

Be direct and specific. If the change is correct and safe, say so clearly
rather than manufacturing concerns.

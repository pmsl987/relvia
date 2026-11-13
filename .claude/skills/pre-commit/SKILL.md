---
name: pre-commit
description: Content review of the change about to be committed — diff focus, comment discipline, hygiene, commit message. The pre-push suite verifies behavior; this catches what a reviewer would. Run before every git commit in the main repo.
---

# Pre-commit review

The pre-push suite verifies behavior; this reviews content — what a
reviewer catches and CI never will. Findings are fixed in the commit
that introduces them, not bookkept for later.

## 1. The change

```bash
git status --short      # nothing rides along unnoticed
git diff --cached       # or the working tree about to be staged
```

- One concern serves the commit subject; everything else moves to its
  own commit.
- A behavior change carries a test that can fail — not one that passes
  either way.
- Frozen zones (PRINCIPLES.md) stop for review before committing.
- No scaffolding leftovers: dead code, commented-out lines, empty
  watchers, TEMP states.

## 2. Comments

- Restating adjacent code — delete.
- Justification and decision-process tone ("like any competitor",
  "the DBA's lever") — commit-message material, not code comments.
- The why stays only where the code cannot carry it: override chains,
  protocol quirks, scoping decisions.
- The same rationale in a test and the code it tests — keep the
  code's copy, trim the test's.

## 3. Hygiene

- Nothing internal enters the commit: docs/ internals, credentials,
  local paths, `.claude/settings.local.json`.
- Public text (comments, commit message) carries no internal decision
  process or metrics.

## 4. Commit message

- Conventional Commits, neutral English, body answers why.

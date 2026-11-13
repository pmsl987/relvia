---
name: pre-push
description: Full local verification suite before pushing the main repo — frontend (eslint, design:audit, vitest, vue-tsc) and backend (go vet, go test, go build). Run before every git push; any failure stops the push.
---

# Pre-push verification suite

CI must never see a failure the workbench could have caught. Run both
suites below before any `git push` of the main repo; all green, then push.

## 1. Frontend (cd frontend)

```bash
npx eslint .            # check without --fix (same as CI)
npm run design:audit    # spacing steps / primary quota / radius steps / hardcoded colors
npm test                # vitest run
npx vue-tsc -b          # type check (CI gets it via npm run build)
```

## 2. Backend (repo root)

```bash
go vet ./...
go test ./internal/...
go build ./cmd/kingfisher-server
```

Notes:

- The MySQL integration tests are env-gated (`KF_TEST_MYSQL_DSN`): they
  run in CI against a disposable container and self-skip locally. Do not
  put database credentials on the command line just to enable them.
- `go build ./cmd/kingfisher-desktop` only when the change touches the
  desktop entry or the wails transport; the server build already covers
  every shared package.
- CI-only checks (npm audit, govulncheck, `go test -race`, vite build)
  stay in CI — they need container/Linux specifics.

## 3. Push order

Main repo first, then `docs/` (the private notes repo). A red suite
stops the push: fix, re-run, then push.

---
name: run-dev
description: Start the Kingfisher dev services — air (Go backend hot reload, listens on 127.0.0.1:8787) and vite (frontend dev server on 5173). Use when asked to start/run the app or the dev services.
---

# Start dev services (air + vite)

Two background processes; start each only if not already running.

## 1. Check current state

```bash
curl -s -o /dev/null -w "vite: %{http_code}\n" http://localhost:5173/ --max-time 3
tasklist //FI "IMAGENAME eq kingfisher.exe" | tail -1   # air-built desktop/server binary
```

- vite `200` → frontend already up, skip step 2.
- Binary listed → backend already up, skip step 3.

## 2. Start vite (frontend)

```bash
cd frontend && npm run dev    # run in background
```

## 3. Start air (backend hot reload)

```bash
air    # repo root, run in background
```

## 4. Verify (wait ~15s for the first Go build)

```bash
curl -s -o /dev/null -w "vite: %{http_code}\n" http://localhost:5173/ --max-time 3   # expect 200
```

The air output must contain `running...` followed by
`kingfisher server listening addr=127.0.0.1:8787`. The Wails desktop
window loads vite's 5173; a plain browser tab works too. Dev-only pages:
`#/dev/ui` (primitive catalog), `#/dev/design` (design studio).

## Known failure modes

- **Port drift**: a leftover node process holding 5173 makes the new vite
  instance bind 5174+ and the desktop window shows a blank/stale page.
  Fix: kill all node processes, restart both services.
- **Watcher stall** (Windows): code changed but nothing hot-reloads —
  air or vite silently stopped watching. Fix: kill the process and
  restart it; do not debug against a stale build.
- air needs ~15s for the first build before `running...` appears; a
  missing binary right after launch is normal, not a failure.

---
name: debug-rec
description: Arm a flight recorder over the user's manual test round — attach to their Chrome (started with --remote-debugging-port), stream UI events (pointer/key/input/IME with data-cell coordinates) to a trace file, take on-demand screenshots. Use when the user starts hands-on testing or reports a symptom to investigate; agent-driven verification is the browser-probe skill instead.
---

# Record a manual test round

The user drives their own Chrome tab; this skill observes it. One
trace directory holds the event stream and screenshots, correlated by
timestamp. Evidence interpretation (which layer to pull for which bug
class) follows docs/DEBUGGING.md in the private notes repo.

## 1. Prerequisites

- vite up (see the run-dev skill); pure `#/dev/*` pages need no backend.
- A Chromium with the debug port:

```bash
curl -s http://127.0.0.1:9222/json/version --max-time 3
```

- If unreachable, the USER launches a dedicated instance — the port
  grants full control of that browser profile, so it never points at
  the daily one (a separate user-data-dir keeps the normal Chrome
  untouched, and both can run at once):

```
! "/c/Program Files/Google/Chrome/Application/chrome.exe" --remote-debugging-port=9222 --user-data-dir="$TEMP/kf-trace/profile" --no-first-run http://localhost:5173 &
```

## 2. Arm the recorder

```bash
cd frontend && node scripts/trace-attach.mjs   # background task; prints the trace path
```

Verify: the output shows `attached <url>` and trace.jsonl grows as
the user clicks around. The 5173 tab may already be open — the first
sweep finds it; a tab opened later is picked up within ~2s.

## 3. Pull evidence

- What the user did: `tail -50 "$TEMP/kf-trace/trace.jsonl"` —
  pointer events carry `data-cell="row,col"` / `data-col`; keydown +
  input pairs show the draft; console.error and pageerror are mixed in.
- What the screen shows now: `cd frontend && node scripts/trace-shot.mjs`
  → shot.png in the same directory (view with Read).
- The trace starts at attach: symptoms from before arming need a
  re-run by the user.

## 4. Known pitfalls

- A previous attach that died leaves the page binding stale — reload
  the 5173 tab before re-arming, or events are swallowed silently.
- Only a Chromium with the port is reachable. The Wails desktop window
  needs `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222`
  set before the app starts.

## Boundaries

Observes only — driving the page and asserting measurable facts is
the browser-probe skill. Screenshots answer "what does it look like";
geometry and ink questions still need pixel measurement, not eyeballing.

# Kingfisher — Agent Instructions

## Project layout

- Go backend (Wails v3 desktop shell + HTTP JSON-RPC server), Vue 3 + TypeScript + Tailwind frontend in `frontend/`.
- `docs/` is a separate private repository holding the internal working set (decisions, discipline, session summaries). A checkout without `docs/` is missing the project's memory — do not treat it as absent.

## Session protocol

- **Session start** (fresh context, after compaction, or a new machine): read the newest summary in `docs/sessions/` to re-attach, then read `docs/PROGRESS.md` / `docs/ROADMAP.md` only if needed.
- **Session end**: write `docs/sessions/YYYY-MM-DD-<topic>.md` with this session's essentials, then run `docs/sync.sh`.
- Never run `git clean -fdx` here: from the main repo's perspective `docs/` is untracked, and clean would delete the entire nested repository.

## Rules of engagement

- Read `docs/PRINCIPLES.md` before writing or reviewing code — architecture red lines, coding standards, UI rules, test discipline.
- Communicate with humans in Chinese. All repository text (comments, commit messages, identifiers) is neutral English; internal decision process stays in `docs/`.
- Conventional Commits, one concern per commit. Experimental intermediate states stay out of git.
- Collaborators push branches and merge via PR; direct pushes to `main` are maintainer-only.
- Before pushing, review all pending content against the checklist in `docs/PRINCIPLES.md` (no internal files, credentials, local paths, or decision process in public-facing text).

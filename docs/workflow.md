# Workflow

How work moves from an idea to a merged change. The rules below reflect the current single-maintainer phase; they are intentionally simple and will be revisited as the project grows.

## Branches

During the early phase the repository keeps two long-lived branches:

- **main** — the default branch. It holds stage-level, runnable states and is what visitors see first.
- **dev** — the integration branch. Day-to-day development lands here first and reaches main in reviewed batches.

Consequences for contributors:

- Branch from the latest `dev` and open pull requests against `dev`.
- Never force-push a shared branch.
- The transition to direct-to-main contributions starts when main can continuously accept small runnable changes without a long-lived integration branch. The maintainer will migrate open PRs, templates, and CI rules before retiring `dev`.

## Issue first, or PR directly?

| Change | How to proceed | Done when |
|---|---|---|
| Small docs, tests, or an independent fix | PR directly to `dev` | CI passes; the description says how the change was verified |
| New driver, interface, storage change, write behavior, or large refactor | Open an issue first; after scope, compatibility, and testing are agreed, branch from the latest `dev` | The issue states acceptance criteria and risks |

## Pull requests

1. Keep one concern per PR; open a [draft](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/proposing-changes-to-your-work-with-pull-requests/about-pull-requests#draft-pull-requests) while the work is unfinished.
2. Reference issues with `Refs #N`. Auto-close keywords (`Closes #N`) only fire on the default branch, so they belong in the dev-to-main merge PR for work that has already been accepted and verified there.
3. The PR description lists: the linked issue, the impact, how it was tested, screenshots for UI changes (with data redacted), and any data-compatibility risk or unverified item.
4. CI must pass. The checks are defined in [.github/workflows/ci.yml](../.github/workflows/ci.yml): frontend lint/audit/tests/build, Go vet, gofmt, govulncheck, race-enabled tests, and builds. Branch protection enforces what the repository settings allow; anything it cannot enforce is reviewed manually by the maintainer.

Task branches merge to `dev` with squash (Conventional Commits titles). Merging `dev` into `main` uses a regular merge commit that preserves ancestry, so the same history is not re-compressed. Dev-to-main merges happen after the maintainer re-verifies the actual candidate commits.

## Issues and task status

A good bug report states: the version or commit SHA, the environment, a minimal reproduction, and the actual versus expected result. A good feature proposal states the use case and what success looks like.

The maintainer triages issues (confirm, de-duplicate, label). Labels in use: `bug`, `enhancement`, `documentation`, `help wanted`, `good first issue`. A `dev`-targeted PR moves the work to "to be accepted"; issues for work merged into `dev` are closed manually after acceptance, with the closing comment naming the commit. Once releases exist, version numbers are added to those notes.

## Community rules

Security issues never go through public issues — see [SECURITY.md](../SECURITY.md). Issue and PR templates ask for the minimum needed information; please redact connection strings, credentials, and business data. AI-assisted contributions are welcome; the submitter remains responsible for the code, its licensing, and its verification.

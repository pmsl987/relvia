# Contributing to Kingfisher

Thank you for your interest in contributing.

## Reporting issues

- **Bugs**: include the Kingfisher version, OS, database type/version, and steps to reproduce.
- **Feature requests**: open an issue describing the *use case* — not just a proposed solution.
- Issues in English or Chinese are both welcome.

## Pull requests

1. Keep PRs focused: one concern per PR.
2. Code style: Go code follows standard formatting (`gofmt`, `golangci-lint`); frontend code follows the project ESLint config.
3. Commits follow [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `chore:`, …).
4. Tests: changes to core logic (`internal/filter`, `internal/driver`, `internal/service`) require unit tests; run `go test -race ./...` before submitting (`-race` needs a C toolchain on Windows); driver changes must pass the integration test suite.
5. New UI strings must go through the i18n layer — no hardcoded copy in components.

## Development setup

The repository is pre-scaffold (milestone M0). Required toolchain: Go, Node.js LTS. Setup instructions will land with the M0 scaffold.

## License

By submitting a contribution, you agree it is licensed under [Apache-2.0](LICENSE).

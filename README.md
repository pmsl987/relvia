<p align="center">
  <img src="docs/assets/kingfisher-logo.png" width="140" alt="Kingfisher" />
</p>

<h1 align="center">Kingfisher</h1>

<p align="center">A relational database exploration tool — browse, filter, and query your data, with table relationships made visible.</p>

> **Status: early development.** The project is at the engineering-foundation stage; installable builds are not available yet.

## Highlights

- **Relation-aware exploration** — select a row and matching rows across foreign-key-related tables are highlighted
- **Structured filtering** — build parameterized conditions visually, no hand-written SQL required
- **Multiple result views** — table, tree, ER diagram, master-detail
- **SQL editor** for free-form queries
- **Three delivery forms** — desktop application, self-hosted web service, Docker

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Contributing](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)

Docs are currently written in Chinese; English translations are welcome.

## Tech Stack

Go (Wails v3) · Vue 3 + TypeScript · SQLite

## Development

The repository scaffold lands with milestone M0. Toolchain prerequisites: Go, Node.js LTS, Wails v3 CLI.

## License

[Apache-2.0](LICENSE)

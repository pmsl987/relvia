# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Project documentation baseline: architecture, roadmap, contributing guide.
- License: Apache-2.0.
- Grid editing: staged cell edits applied in one server-side transaction (stoppable mid-flight with rollback), explicit NULL entry, column fill over loaded rows, and staged row deletes (Delete key or context menu, rendered as a red-marked row until applied).
- Loss guards: closing a tab, reloading with staged edits, or quitting all ask before discarding; closing a tab aborts its in-flight query or apply on the server.
- Apply failures name the failing row by its primary key and translate common MySQL constraint errors (foreign-key references, missing parent, duplicate key) instead of echoing driver text; an error toast announces the failure while the footer keeps the readout.
- Refresh refetches in place and keeps the scroll position; a new filter or sort snaps back to the top.
- The server binary warns on startup when bound to a non-loopback address — it carries no authentication yet.

### Fixed

- Closing one tab no longer discards the other tabs' cached state (staged edits, scroll, column widths survive).
- Replacing loads drop staged edits instead of merging them onto the new rows by stale indices.
- A backgrounded table tab no longer reacts to typing: its column-fill key listener stays armed only while the tab is active.
- An unreachable connection no longer breaks the ER view: relation lookup keeps manual edges and the reachable connections' foreign keys instead of failing wholesale.
- Driver failures surface as translated messages: an unreachable host names its endpoint ("could not reach host:port") instead of a generic internal error.
- The schema tree announces per-node fetch failures as a toast; its error banner stays reserved for the connection list itself failing (no tree to show).
- Long queries no longer fail at 10 seconds: reads are uncapped like every desktop client (MySQL sends nothing while a query executes, so a read deadline was a hidden query time limit); Stop and closing a tab still cancel in-flight queries.

### Changed

- The SQL editor runs any statement — the client-side read whitelist is gone. Grid editing already made writes a first-class feature, and the server account's own privileges are the only gate, as in any database client. Read-only connections still reject writes server-side.
- Hiding a column with unapplied edits asks first; confirming hides the column and discards those edits (they would otherwise apply invisibly).
- Upgraded Wails v3 from beta.25 to 3.1.0; the JavaScript runtime is pinned to the same version.
- Dev pages consolidated: the primitive catalog is the design studio's leading page (`#/dev/design`); the `#/dev/ui` route is gone.
- The vite dev server listens on the LAN for device testing; the RPC backend stays loopback-only behind the proxy.

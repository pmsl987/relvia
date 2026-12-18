# Security Policy

## Reporting a vulnerability

Do **not** open a public issue for security problems.

Use GitHub's private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability**. This keeps the report private between you and the maintainer. If the feature is unavailable, contact the maintainer through GitHub.

Please include: the affected component (server or desktop), the commit SHA you tested, a description of the issue, and steps or a proof of concept to reproduce it. Do not include real credentials or business data.

## Scope

In scope: anything that lets untrusted input reach data, credentials, or the host beyond its intended boundary — for example the RPC surface of the web service, the `/export/download` endpoint, connection credential storage, SQL generation for the supported drivers, and the desktop webview bridge.

Out of scope: the lack of authentication on the web service itself. The service is documented as loopback-only and not for direct internet exposure ([docs/development.md](docs/development.md)); reports that only restate this will not be treated as vulnerabilities, though hardening proposals are welcome as normal issues.

## Supported versions

No releases exist yet; builds are identified by commit SHA. Reports against the latest `dev` head are actionable; older SHAs are fixed only if the problem still exists there.

## Response

This is an early-stage project maintained by one person. Reports are triaged as fast as circumstances allow; fixes are credited to the reporter unless they prefer otherwise.

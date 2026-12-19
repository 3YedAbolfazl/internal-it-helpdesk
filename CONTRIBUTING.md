# Contributing

[نسخه فارسی](docs/CONTRIBUTING.fa.md)

1. Fork the repository and create a topic branch.
2. Use Node.js 22.12+ and run `npm ci`.
3. Configure only a synthetic/authorized test environment; never commit `.env` or real ticket data.
4. Run `npm test` and update relevant tests. Run `npm run build:css` for CSS changes.
5. Open a focused pull request describing the behavior change and verification.

Keep the Persian RTL layout and existing API compatibility unless the change explicitly requires an alternative. Report vulnerabilities privately as described in SECURITY.md. Contributions are licensed under MIT unless otherwise stated.

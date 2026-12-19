# Changelog

[نسخه فارسی](docs/RELEASES.fa.md)

## 1.1.0

- English LTR interface alongside the original Persian RTL interface, with a header language switch.
- English FAQ, notification copy, known API errors and Excel report labels; shared authentication and ticket storage.
- Generated English assets, localization checks and authorization tests.
- English desktop and mobile preview gallery.

## 1.0.0

- Initial organization-neutral release candidate.
- Persian RTL employee and IT administrator portals, Active Directory authentication, ticket management, FAQ and PWA.
- Source-only release: removes organization-specific credentials, internal hostnames, usernames, logos and production data.
- Requires deployment-specific directory configuration and LDAPS; defaults to loopback binding and optional outbound connectivity probes disabled.
- Includes MIT license, font license, configuration template, bilingual setup documentation and CI.

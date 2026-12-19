# Internal IT Helpdesk — English Documentation

**Author:** Abolfazl Farshchi · **License:** MIT · **Interface:** English (LTR) and Persian (RTL) · **Deployment:** self-hosted

[Project home](../README.md) · [مستندات فارسی](README.fa.md) · [English screenshot gallery](SCREENSHOTS.en.md) · [Deployment guide](DEPLOYMENT.md) · [Security policy](../SECURITY.md) · [Contributing](../CONTRIBUTING.md)

## 1. Overview

Internal IT Helpdesk is an open-source IT support ticketing application for organizations that want to operate their own service and retain control over their support data. Employees sign in with their existing organizational Active Directory account, submit support requests, attach files, and track progress. IT technicians work in a separate, access-controlled administrator portal.

Both interfaces run on the same application and share the same sessions, ticket database, permissions and attachments. English uses a left-to-right layout; Persian uses a right-to-left layout. Select **English** or **فارسی** in the header to change the interface. The switch navigates to the corresponding page; save or submit any unsaved form before switching.

## 2. Features

| Area | Capability |
|---|---|
| Employee portal | Create requests, attach files, filter and track personal tickets, and reply to technicians |
| IT workspace | Search requests, assign to yourself, manage status, reply and keep private internal notes |
| Priorities | Normal, High and Urgent |
| Categories | Network & internet, Hardware & printers, Software & email, Accounts & access, Cameras & security, Other |
| Attachments | Approved file formats, up to 10 MB per attachment |
| Reports | Excel export for authorized administrators, localized column headings and ticket labels |
| Authentication | Microsoft Active Directory over LDAPS, explicit authorized administrator group or usernames |
| Languages | English LTR and Persian RTL, with translated interface, alerts, FAQ and report labels |
| Appearance | Responsive desktop/mobile layout, light and dark themes |
| PWA | Installable web interface with supported browsers; ticket operations require server connectivity |
| Self-service help | Built-in troubleshooting articles and relevant suggestions while creating a ticket |
| Reliability | Atomic asynchronous persistence, indexed views, idempotency, rate limits, bounded writes/uploads/exports |
| Security | Server-side authorization, validation, session revocation, audit events, origin checks and security headers |

There is no independent SMTP/email notification service. In-app and browser notifications depend on polling, connectivity and browser support.

### Application preview

| Windows desktop | Mobile |
|:---:|:---:|
| [<img src="screenshots/en-desktop-03-employee-portal.jpg" alt="English employee portal on Windows" width="720">](screenshots/en-desktop-03-employee-portal.jpg) | [<img src="screenshots/en-mobile-03-employee-portal.jpg" alt="English employee portal on mobile" width="240">](screenshots/en-mobile-03-employee-portal.jpg) |
| [<img src="screenshots/en-desktop-10-admin-workspace.jpg" alt="English administrator workspace on Windows" width="720">](screenshots/en-desktop-10-admin-workspace.jpg) | [<img src="screenshots/en-mobile-10-admin-workspace.jpg" alt="English administrator workspace on mobile" width="240">](screenshots/en-mobile-10-admin-workspace.jpg) |

[View all 22 English screenshots](SCREENSHOTS.en.md) · [Persian screenshots](SCREENSHOTS.md)

## 3. Architecture

| Technology | Purpose |
|---|---|
| Node.js and Express | HTTP service and ticket API |
| ldapts | Secure directory authentication |
| HTML, JavaScript and Tailwind CSS | Responsive browser interface |
| Multer | Attachment upload handling |
| ExcelJS | Localized Excel reports |
| JSON and local files | Indexed, atomic ticket storage |
| GitHub Actions | Automated tests and generated asset checks |

```mermaid
flowchart TD
    U["Employees and IT technicians"] -->|"HTTPS"| P["Internal reverse proxy"]
    P -->|"Loopback"| H["Node.js Helpdesk"]
    H -->|"LDAPS"| A["Active Directory"]
    H --> D["Private tickets, uploads and logs"]
```

The service requires no separate database. Use only one Node process per data directory on a local disk; do not share the same JSON store among service replicas.

## 4. Prerequisites

- Node.js 22.12 or later and npm.
- Authorized access to an Active Directory environment with validated LDAPS certificates.
- Writable private local-disk data storage.
- A modern browser.
- For organization-wide use, an approved internal HTTPS reverse proxy, DNS name, trusted certificate and firewall rules.

## 5. Installation

Clone the public repository or use **Code → Download ZIP** in GitHub:

```sh
git clone https://github.com/3YedAbolfazl/internal-it-helpdesk.git
cd internal-it-helpdesk
npm ci
```

Create your own configuration:

Windows PowerShell:

```powershell
Copy-Item .env.example .env
```

Linux/macOS:

```sh
cp .env.example .env
```

Edit the file using settings for your authorized directory environment. The following is an illustrative configuration only:

```dotenv
HOST=127.0.0.1
PORT=3000
AD_URL=ldaps://dc01.example.test:636
AD_DOMAIN=example.test
AD_NETBIOS=EXAMPLE
AD_BASE_DN=dc=example,dc=test
AD_IT_GROUP_DN=CN=Helpdesk Administrators,OU=Groups,DC=example,DC=test
AD_TLS_CA_FILE=
```

Use a trusted private-CA PEM certificate if necessary. Never disable certificate validation.

```sh
npm start
```

On the host computer, open:

- **English:** [http://localhost:3000/en/login.html](http://localhost:3000/en/login.html)
- **فارسی:** [http://localhost:3000/login.html](http://localhost:3000/login.html)

The default listener is restricted to loopback. Follow the [deployment checklist](DEPLOYMENT.md) for access from other computers; do not expose the Node service directly to the internet. Authentication fails closed when AD is unconfigured or unavailable. No default password or authentication bypass is provided.

## 6. Configuration reference

| Variable | Purpose |
|---|---|
| `HOST`, `PORT` | Listen address and port (default 127.0.0.1:3000) |
| `APP_TIMEZONE` | Time zone for stored/server-side dates and reports (default Asia/Tehran) |
| `AD_URL` | LDAPS controller URL with a hostname matching its certificate |
| `AD_DOMAIN` | DNS domain name |
| `AD_NETBIOS` | Optional NetBIOS domain name |
| `AD_BASE_DN` | Directory search base |
| `AD_IT_GROUP_DN` | Preferred exact dedicated IT administrator group DN |
| `AD_IT_GROUP_CN` | Optional alternative group CN |
| `AD_ADMIN_USERS` | Optional comma-separated named administrators |
| `AD_TLS_CA_FILE` | Trusted private CA certificate file (PEM), when required |
| `TRUST_PROXY` | Set true only when exactly one trusted reverse proxy directly connects to Node |
| `COOKIE_SECURE` | Set true for production HTTPS |
| `ALLOWED_ORIGINS` | Authorized service origin(s); use actual internal HTTPS hostname |
| `SESSION_TTL_HOURS` | Session lifetime (default 8 hours) |
| `SESSION_SECRET` | Per-installation signing secret; generated locally if empty |
| `DATA_DIR` | Private local storage (default data/) |
| `UPLOADS_DIR`, `LOGS_DIR` | Optional separate upload and log paths |
| `ENABLE_INTERNET_PROBE` | Optional outbound TCP connectivity checks; disabled by default |

Never publish the real .env file, private keys, internal addresses, production tickets, uploaded files, audit logs or session data.

## 7. Using the application

### Employees

1. Sign in with an authorized domain account.
2. Select **Create a ticket**. Enter department, category, priority, subject and a detailed description. Attach an approved file if required.
3. Save the tracking ID after submission.
4. Open **Track tickets**, filter by status, and select a request to read replies or send a follow-up.
5. Close a finished request if appropriate.

### IT technicians

After signing in with an authorized administrative account, choose the IT support portal. Use the queue to select, assign, review and answer requests. Use internal notes for technician-only discussion. Export the localized Excel report with **Export to Excel**.

Status labels: **New**, **In progress**, **Answered**, **Closed**.

The English labels map to the existing shared ticket values; the storage schema and security rules are unchanged. Existing ticket text, names, department names and messages are **not automatically translated**. English dates use Gregorian display for records with ISO timestamps; legacy records without timestamps use their original stored dates with normalized digits. English UI timestamps use the browser's local time zone; exported dates use APP_TIMEZONE.

## 8. Source layout and localization

| File / directory | Purpose |
|---|---|
| `server.js` | Service, authentication, authorization, ticket API, exports and persistence |
| `public/*.html` | Persian source templates |
| `public/auth.js`, `public/js/pwa.js` | Shared source browser logic |
| `public/js/faq-data.js` | Persian FAQ |
| `locales/ui.en.json` | English UI text and controlled-label translations |
| `locales/api.en.json` | English API error messages |
| `locales/faq.en.json` | English FAQ text and search keywords, in the same order as the Persian source |
| `scripts/build-english.js` | Generates English HTML and JS from Persian sources plus translation files |
| `locales/en/` | Generated English HTML, served only by explicit authorized routes |
| `public/en/` | Generated English browser assets and English CSS |
| `public/css/` | Stylesheets |
| `tests/` | Automated tests and isolated load harness |
| `.github/workflows/ci.yml` | CI checks |

After updating source templates, UI strings or FAQ content, edit the corresponding translation maps, then regenerate the English assets and CSS:

```sh
npm run build:english
npm run build:css
npm run check:english
npm test
```

Do not manually edit generated English HTML or JS. The build rejects missing UI translations and mismatched FAQ counts. The `lang=en` query parameter localizes known API error messages and the Excel export without changing ticket API field values or user content.

## 9. Backups and operations

Data, uploads, logs and session files are created outside the public directory. Protect these using OS permissions. For a consistent backup, stop writes and gracefully stop the service before copying all configured data locations, or use a verified consistent snapshot. Keep backups private, separate from the live data, and test restoration in an isolated environment.

See the [deployment checklist](DEPLOYMENT.md) for reverse proxy settings, account permissions, monitoring, recovery and rollout.

## 10. Verification

```sh
npm run check:english
npm test
npm run test:load -- --quick
```

The tests use temporary storage and synthetic sessions. The load harness starts an isolated server; run it only in an authorized environment and review resource limits. A successful synthetic test is not a guarantee of production capacity or real AD connectivity.

## 11. Troubleshooting

| Problem | Check |
|---|---|
| npm not found | Node.js installation and PATH |
| Sign-in page unavailable | Node process, listener address, port conflicts |
| Sign-in page opens but login fails | LDAPS reachability, DNS, CA trust, domain / base DN |
| IT portal unavailable | Administrator group membership, explicit administrator usernames, session validity |
| HTTP 429 | Rate limit; follow Retry-After and avoid repeated requests |
| HTTP 503 | Directory availability, server load or bounded processing limits |
| HTTP 409 | Another user changed the ticket; refresh and review |
| Attachment rejected | File size, extension and upload directory permission |
| Data missing after moving server | DATA_DIR and separate upload/log paths |
| Other computers cannot reach service | Internal DNS, HTTPS reverse proxy, firewall and network routes |
| English template check fails | Update localization maps and regenerate English files and CSS |

Do not replace corrupted ticket JSON with an empty file. Make a backup and investigate the storage error.

## 12. Known limitations

- Active Directory is required; validate real employee and administrator sign-in in each deployment.
- Local JSON storage and unpaginated lists target modest deployments. Reassess storage and pagination for larger installations.
- Email/SMTP delivery is not implemented.
- Group membership changes may not take effect until session expiry or revocation.
- CSP currently permits inline scripts/styles; deployment owners should review dependencies, upload malware scanning, rate limits and data recovery.
- Optional internet connectivity probes are disabled by default.
- User-supplied ticket content is never automatically translated.
- This software is provided without a guarantee of absolute security or uptime.

## 13. License and contributions

The application is distributed under the [MIT License](../LICENSE), copyright 2026 Abolfazl Farshchi. The bundled Vazirmatn font and dependencies have separate licenses; see [third-party notices](../THIRD_PARTY_NOTICES.md).

Follow the [contribution guide](../CONTRIBUTING.md) to submit improvements. Report sensitive vulnerabilities privately using the [security policy](../SECURITY.md).

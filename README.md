# Internal IT Helpdesk

Self-hosted IT ticketing for small organizations, with Microsoft Active Directory authentication and English (LTR) and Persian (RTL) web interfaces.

**Author:** Abolfazl Farshchi · **License:** MIT · **Languages:** English (LTR) · Persian (RTL)

**[🇮🇷 مستندات کامل فارسی](docs/README.fa.md) | [English documentation](docs/README.en.md) | [English screenshots](docs/SCREENSHOTS.en.md) | [تصاویر فارسی](docs/SCREENSHOTS.md)**

<div dir="rtl">

### معرفی فارسی

**Internal IT Helpdesk** یک سامانه رایگان و متن‌باز تیکتینگ داخلی سازمانی است که برای مدیریت درخواست‌های پشتیبانی فناوری اطلاعات، ارتباط با اکتیو دایرکتوری و ارائه پنل مجزای کارکنان و کارشناسان IT طراحی شده است.

- نصب مستقل روی سرور سازمان و نگهداری اطلاعات در اختیار خود سازمان
- رابط کاربری فارسی و انگلیسی، پیگیری تیکت، پیوست، پاسخ کارشناسان، تخصیص درخواست و گزارش Excel
- احراز هویت با Active Directory و مدیریت دسترسی کاربران و مدیران
- مجوز MIT به نام **Abolfazl Farshchi**

**[معرفی امکانات، آموزش نصب، تنظیمات و رفع اشکال به فارسی](docs/README.fa.md)**

[راهنمای استقرار سازمانی](docs/DEPLOYMENT.fa.md) · [سیاست امنیتی](docs/SECURITY.fa.md) · [راهنمای مشارکت](docs/CONTRIBUTING.fa.md) · [تاریخچه تغییرات و مجوزها](docs/RELEASES.fa.md)

</div>

[Deployment guide (English)](docs/DEPLOYMENT.md) · [Security policy (English)](SECURITY.md)

## English interface preview

The English interface shares the same data, accounts and permissions as Persian. Choose the language in the application header.

| Windows desktop | Mobile |
|:---:|:---:|
| [<img src="docs/screenshots/en-desktop-03-employee-portal.jpg" alt="English employee portal — Windows" width="720">](docs/screenshots/en-desktop-03-employee-portal.jpg) | [<img src="docs/screenshots/en-mobile-03-employee-portal.jpg" alt="English employee portal — Mobile" width="240">](docs/screenshots/en-mobile-03-employee-portal.jpg) |
| [<img src="docs/screenshots/en-desktop-10-admin-workspace.jpg" alt="English administrator workspace — Windows" width="720">](docs/screenshots/en-desktop-10-admin-workspace.jpg) | [<img src="docs/screenshots/en-mobile-10-admin-workspace.jpg" alt="English administrator workspace — Mobile" width="240">](docs/screenshots/en-mobile-10-admin-workspace.jpg) |

**[View all 22 English screenshots](docs/SCREENSHOTS.en.md)** · **[Full English documentation](docs/README.en.md)**

## Persian interface preview | نمای فارسی سامانه

Actual application screenshots from Windows Chrome and a simulated mobile viewport. All displayed accounts and tickets are fictional.

<div dir="rtl">

تصاویر واقعی نسخه عمومی سامانه در ویندوز و نمای شبیه‌سازی‌شده موبایل، با داده‌های نمونه و بدون اطلاعات سازمانی.

</div>

### Employee portal | پورتال کارکنان

| Windows / دسکتاپ | Mobile / موبایل |
|:---:|:---:|
| [<img src="docs/screenshots/desktop-03-employee-portal.jpg" alt="Employee portal — Windows desktop" width="720">](docs/screenshots/desktop-03-employee-portal.jpg) | [<img src="docs/screenshots/mobile-03-employee-portal.jpg" alt="Employee portal — Mobile" width="240">](docs/screenshots/mobile-03-employee-portal.jpg) |

### Administrator workspace | پنل کارشناس IT

| Windows / دسکتاپ | Mobile / موبایل |
|:---:|:---:|
| [<img src="docs/screenshots/desktop-10-admin-workspace.jpg" alt="Administrator workspace — Windows desktop" width="720">](docs/screenshots/desktop-10-admin-workspace.jpg) | [<img src="docs/screenshots/mobile-10-admin-workspace.jpg" alt="Administrator workspace — Mobile" width="240">](docs/screenshots/mobile-10-admin-workspace.jpg) |

**[Browse all 22 Persian screenshots / مشاهده گالری کامل ۲۲ تصویر فارسی](docs/SCREENSHOTS.md)**

## Features

- Employee portal for creating, attaching files to, following and replying to IT support tickets.
- Administrator portal for assignment, priority and status management, internal notes and Excel export.
- Active Directory authentication with explicit administrator group or username configuration.
- English and Persian interfaces, localized FAQ and Excel reports, dark/light themes, PWA support and a built-in FAQ.
- Server-side access control, input validation, session revocation, rate limits, audit logs, duplicate-submission protection and backpressure.
- Flat-file storage with indexed in-memory views and asynchronous atomic writes; no separate database required.

## Quick start

Requirements: Node.js **22.12 or newer**, npm, and an authorized Active Directory environment with LDAPS enabled. No AD credentials, test-user accounts or company-specific settings are included.

1. Clone or download this repository and open its directory.
2. Install the pinned dependencies:
   ```sh
   npm ci
   ```
3. Copy the sample configuration:
   - Linux/macOS: `cp .env.example .env`
   - Windows PowerShell: `Copy-Item .env.example .env`
4. Edit `.env` with your own domain controller hostname, AD domain/base DN, administrator group DN and certificate authority path if needed.
5. Start:
   ```sh
   npm start
   ```
6. Open [English](http://localhost:3000/en/login.html) or [فارسی](http://localhost:3000/login.html). Switch languages from the header.

The server binds to loopback by default. Without a configured and reachable directory, the login page is available but authentication intentionally fails closed. There is no demo-password or admin bypass.

For LAN deployment, follow [the deployment guide](docs/DEPLOYMENT.md) and use HTTPS plus LDAPS. Never expose the Node server directly to the internet.

## Verification

```sh
npm test
npm run test:load -- --quick
npm run build:english
npm run check:english
npm run build:css
```

Unit/integration tests use synthetic sessions and temporary storage. The load harness starts a separate local process with generated data, and does not target a deployed instance or live AD. Review its limits before running it on a shared computer. Benchmark results are machine-specific; short tests are not a capacity guarantee.

## Storage and configuration

All application data is separate from the source under `data/` by default. `DATA_DIR`, `UPLOADS_DIR` and `LOGS_DIR` may be configured. Run **a single Node process** per data directory on a local disk. Back up data while the application is stopped or use a verified consistent snapshot, and protect the backup against access and loss.

The public edition includes no production tickets, uploaded files, secret, audit logs, or internal infrastructure addresses.

## Scope and known limitations

- English and Persian UI labels are localized; ticket text, names, departments and messages are not automatically translated. See the [localization guide](docs/README.en.md#8-source-layout-and-localization).
- Directory login and TLS must be verified against each deployment's own AD; the isolated automated tests do not validate a real AD bind.
- JSON file storage and unpaginated ticket lists are intended for modest deployments. Reassess storage and pagination for larger workloads.
- SMTP/email dispatch is not implemented. In-app notification behavior depends on polling and browser support.
- Session permissions are cached until expiry/revocation; plan how to invalidate privileged sessions when group membership changes.
- CSP retains inline script/style allowances for the current HTML structure. Dependency advisories, upload malware scanning, rate-limit policy and backup/restore should be evaluated by each operator.
- Optional internet-status probes are disabled by default; enabling them makes outbound TCP connections to two public DNS-provider addresses.
- Not a substitute for an organization-specific security review. No promise of zero vulnerabilities or guaranteed uptime.

## License and credits

Application code is available under the [MIT License](LICENSE), copyright 2026 Abolfazl Farshchi. The bundled Vazirmatn font is separately licensed under the [SIL Open Font License 1.1](public/fonts/OFL.txt). npm dependencies retain their respective licenses. See [third-party notices](THIRD_PARTY_NOTICES.md).

Contributions are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

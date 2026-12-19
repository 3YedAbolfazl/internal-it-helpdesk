# Deployment checklist

[نسخه فارسی](DEPLOYMENT.fa.md)

This is a self-hosted application, not a hosted service. Configure it for your own IT environment.

## Active Directory

- Use an AD DC FQDN and LDAPS (typically TCP 636) with a certificate whose hostname and trust chain validate on the application host.
- Supply `AD_TLS_CA_FILE` for a private CA; do not disable certificate validation.
- Set `AD_DOMAIN`, `AD_NETBIOS` (optional), and `AD_BASE_DN`.
- Set `AD_IT_GROUP_DN` to an exact dedicated AD group DN; alternatively configure an explicit group CN or named users. Keep the lists empty when unused.
- Verify employee and IT administrator access and that a nonmember cannot access administrative routes. Verify TLS, account lockout policies, disabled users and group membership behaviors using authorized accounts. Nested group resolution and immediate removal of privileges are not guaranteed.

## Windows Server / internal reverse proxy

- Install Node.js 22.12+ and run `npm ci` from the application directory.
- Configure `.env` and keep it outside public sharing. Bind Node to 127.0.0.1.
- Configure an approved internal HTTPS reverse proxy (e.g. IIS with URL Rewrite/ARR) and a trusted certificate. Forward the original Host and correct HTTPS information; configure exactly one trusted proxy if using `TRUST_PROXY=true`. Restrict access so clients cannot bypass the proxy.
- Set `COOKIE_SECURE=true`, `TRUST_PROXY=true` only for that topology, and `ALLOWED_ORIGINS=https://helpdesk.example.test` (replace with actual hostname).
- Use a dedicated least-privilege service identity and an approved service wrapper/process manager configured with the project as working directory and `npm start` (or equivalent Node command); enable restart on failure.
- Keep data, uploads, session secret, revoked sessions and audit logs private with OS access controls. Never grant anonymous write access. Limit inbound traffic to the required internal HTTPS service.
- Monitor process health, resource usage and backups. `GET /api/health` exposes operational metrics; restrict that path to trusted monitoring clients at the proxy.

## Backups and recovery

Set an explicit local-disk `DATA_DIR`. For flat-file consistency, stop accepting writes and gracefully stop the service before copying the directory (plus separately configured uploads/logs). Keep encrypted protected backups outside the application directory. Restore to an isolated test location first, then verify ticket count, attachments and login. Do not copy production data into public Git repositories. Rotating a session secret invalidates existing sessions.

## Rollback

Keep the previous known-good source revision and a consistent pre-upgrade data backup. Stop the service, restore the compatible code and data if necessary, start it, and verify login, ticket creation, permissions and attachment access before reopening access.

## Before going live

- Validate real AD login (user and admin) over TLS.
- Review actual user activity, error rates, resource limits and log retention.
- Run a sustained representative test in an isolated environment, not against the live company network.
- Check dependency advisories with `npm audit`; evaluate findings and update the lockfile with testing.
- Confirm restore works; document the owner and incident escalation process.

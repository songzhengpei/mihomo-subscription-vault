# Security Policy

## Secrets

The optional home recovery job uses a separate `RELAY_HEALTH_TOKEN` with
at least 32 characters. Generate 32 random bytes and encode as hex. Store
the same value as a Worker secret and in the router's root-only curl file.
The probe accepts only an authenticated POST and checks the fixed private
health endpoint. It cannot fetch arbitrary URLs or read subscriptions.
Keep this token out of cron entries, shell history, diagnostics, ZIP exports
and Git. Rotate both copies together if exposed.

The backend preserves user-supplied network settings. Before importing a
profile on another device, check its effective controller, proxy and DNS
listeners. Restrict management access to loopback or protect remote
management with authentication and network access controls.

New one-click deployments require one Cloudflare Worker Secret, never stored in
source code:

- `INSTANCE_SECRET` - at least 32 bytes; encrypts the generated instance
  configuration stored in the private R2 bucket

Existing deployments may continue to use the legacy Worker Secrets:

- `ADMIN_TOKEN` - Admin authentication token
- `DOWNLOAD_TOKEN` - Provider download authentication token
- `ADMIN_USERNAME` - Admin web login username
- `ADMIN_PASSWORD_HASH` - PBKDF2-SHA256 password derivation; never store plaintext
- `SESSION_SECRET` - Independent key used to sign short-lived admin sessions

When legacy Secrets are not present, first-run setup generates the admin token,
download token, password derivation, and session signing key. They are encrypted
with AES-GCM before being written to R2. Losing or rotating `INSTANCE_SECRET`
without a migration makes that configuration unreadable.

## Never Commit

- `.dev.vars` files
- `wrangler.production.jsonc`
- Real tokens or subscription URLs
- Worker secrets

## SSRF Protection

The system blocks access to:

- localhost and loopback addresses
- Private IP ranges (10.x, 172.16-31.x, 192.168.x)
- Link-local addresses (169.254.x.x)
- Cloud metadata endpoints

## Token Comparison

Tokens are compared using timing-safe comparison to prevent timing attacks.

## Admin Browser Sessions

- Browser login uses an `HttpOnly`, `Secure`, `SameSite=Strict` session cookie.
- Sessions are signed, server-expiring after eight hours, and are not persisted by the browser.
- Unsafe cookie-authenticated requests must be same-origin.
- Login responses use generic credential errors. Login and initial setup use separate per-client keys on the Cloudflare rate limiter.
- `ADMIN_TOKEN` remains available only for compatible script/API authentication.

## R2 Data

- Version distribution metadata records the source host. Private source settings contain complete upstream URLs, user agents and route preferences. Restrict access to the entire bucket.
- WebDAV settings and LLM credentials use AES-GCM with separate HKDF-SHA256 keys derived from `INSTANCE_SECRET`. Save existing WebDAV settings once to upgrade legacy plaintext. Keep the original secret with your recovery keys.
- A SlClash exchange ZIP can include fixed URLs, node credentials, native provider URLs and dependency snapshots. Store it privately. An independent [encrypted object backup](docs/vault-recovery.md) needs separate protection for its keys.
- A private relay receives the full upstream URL for each request. Run it on a trusted, isolated host with loopback-only listening and a fixed VPC service. Never expose its HTTP port to the Internet. Do not commit tunnel tokens, state directories or SSH keys.
- All versions are immutable
- Path traversal is prevented via slug validation

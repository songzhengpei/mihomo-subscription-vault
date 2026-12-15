# Upstream fetch compatibility

## 403 reproduction

The affected subscription URL was tested with its credential removed from all
recorded output. The response varies by `User-Agent`, but succeeds from a normal
client network:

| Request profile        | Status | Content                 |
| ---------------------- | -----: | ----------------------- |
| Browser UA             |    200 | Base64 URI subscription |
| `clash-verge/v2.4.5`   |    200 | Full Clash YAML         |
| SlClash application UA |    200 | Full Clash YAML         |

The same URL was then tested from the production-equivalent remote runtime:

| Fetch path                                   | Status | Content          |
| -------------------------------------------- | -----: | ---------------- |
| Worker `fetch()`                             |    403 | HTML denial page |
| Browser Run with native Chromium fingerprint |    403 | HTML denial page |
| Browser Run with the configured Clash UA     |    403 | HTML denial page |

Changing `Accept`, redirects, or the browser fingerprint cannot make this
specific upstream reachable because both available remote network paths are
denied before subscription parsing begins.

## SlClash comparison

SlClash downloads profiles through `Dio.get<Uint8List>` backed by Dart
`HttpClient`. It sets the application `User-Agent` and follows the normal HTTP
client behavior. It does not depend on a special Cookie, referer, authorization
header, or subscription-specific request transformation.

This confirms two separate compatibility requirements:

1. Preserve a Clash-compatible UA so compatible airports can return Clash YAML.
2. Provide a private alternate egress path when the normal remote paths are
   denied.

## Acquisition modes

The default `auto` mode starts with a direct request. HTTP 403 triggers the browser when configured. A remaining 403 allows the private relay. A successful HTTP response with invalid content fails validation. Explicit `direct`, `browser` and `relay` modes use only the selected path. The saved mode travels with the private source settings.

A raw upload replaces content while preserving any existing online route. A file-only entry accepts another upload or a new source URL. Neither client refreshes nor a WebDAV export fetch the upstream. See the [manual update workflow](../README.md#手动上传与后续更新).

## Home relay

For each update, correlate `provider-fetch:completed` (response headers)
with `provider-update:finished` (final outcome) by request ID. The final
event reports `completed`, `partial` or `failed`, the last stage and
`timingsMs` for stages reached. Fetch includes reading the body. DNS
verification is part of sync, so do not add its duration twice.
`imm-dns:verified` reports reuse and target count. A failed DNS check
can leave a newly saved source paired with the previous managed profile.

The optional [router check](private-upstream-relay.md#隧道自动恢复)
uses no airport credentials. An upstream HTTP 403, subscription expiry or
manual authorization window cannot trigger a tunnel restart.

The [home deployment](private-upstream-relay.md) runs cloudflared and the relay on a single host. Keep the VPC origin fixed at IPv4 loopback port 8788. Using `localhost` can cause failed IPv6 connection attempts when only IPv4 is listening. Tailscale may provide administrative access independently.

1. The binding reaches a non-public relay through an account-owned Tunnel.
2. The relay validates every initial and redirected URL against SSRF rules.
3. The relay performs a bounded GET with the configured client UA.
4. Only the response body and approved subscription metadata headers return to
   the Worker.
5. Application fetch logs identify the slug, request ID, method, status and timing. Avoid logging raw URLs, headers or response bodies. Review platform request logs separately.

The relay is a generic compatibility path. No airport hostname, subscription
path, or credential is hard-coded into application logic.

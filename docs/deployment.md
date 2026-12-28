# Deployment and operations

## Local development

`npm run dev` builds then serves on `127.0.0.1:3004`. The broker is disabled by
default. `.env` is excluded from Git. Only the public nickname and model variables are
embedded in the JavaScript bundle; server keys are read by the Node process.

The browser's origin must exactly match `APP_ORIGIN`; localhost and 127.0.0.1 are
different origins. The broker rejects cross-origin requests, oversized payloads,
arbitrary room options and requests without idempotency keys. It permits at most
ten new request keys per ten minutes per process, caching concurrent retries.
Upstream timeouts are uncertain outcomes; the same request key is retained.

Use your own sandbox key first. Match AI credential ownership to the room API
account. API key origin restrictions, provider billing and account entitlements
still apply. The production MediaSFU hostname can serve sandbox-key rooms; the
hostname alone does not identify the key type.

## Before exposing it publicly

1. Deploy behind an HTTPS reverse proxy, forwarding to the loopback Node listener.
   Set `APP_ORIGIN` to the canonical HTTPS origin and verify certificate/redirects.
2. Protect session creation with your app's authenticated or signed invitation
   admission. This starter does **not** implement a multi-tenant invite service.
   Origin checking is not authentication; an attacker can forge HTTP headers.
3. Add persistent per-account/session quotas, rate limiting and idempotency storage.
   The bundled in-memory quota resets on restart and does not coordinate replicas.
4. Keep account/provider keys in your secret manager, rotate via normal account
   tooling and log status/categories only. Never log room secrets or signed links.
5. Define retention, consent and secure delivery for evidence. This MVP has no
   server archive or access-controlled evidence portal. Never upload real claim
   files to a public source repository or analytics service.
6. Validate permissions, recording, actual AI responses, playback and room cleanup
   on the devices/browsers you support. Keep the WebM interoperability limitation
   visible until your archival workflow is accepted.

Build with `npm ci && npm test && npm run build`; start with `npm start` under your
service manager. `/healthz` returns process health and whether the broker is
enabled; it is not proof of working media, provider credentials or a clean room.

For support, collect UTC, step, browser/OS and sanitized error category. Do not
ask customers to submit keys, room secrets or private recordings in GitHub issues.

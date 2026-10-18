# Architecture

```text
Inspector console -> inspection link/QR -> customer consent
Customer browser -> same-origin server broker -> MediaSFU rooms API
Customer browser <-> MediaSFU SDK room + configured AI pipeline
Local camera/mic -> optional MediaRecorder + stills -> sealed ZIP
Customer shares ZIP -> inspector console verifies locally
```

The broker posts a fixed ten-minute/two-seat data-buffer room to `/v1/rooms/`.
Account keys stay server-side; the browser receives the room-scoped SDK envelope.
The room participant is `agent`, within the backend's ASCII name contract. Browser
inputs cannot choose account, duration, room flags or an arbitrary upstream URL.

AI credential nicknames are non-secret public identifiers on the room owner's
account. Provider keys resolve inside the MediaSFU service. Audio/video are sent
to that service and the selected AI providers after consent. Local evidence is
not uploaded by this starter: it stays in browser memory until export/share.

Required/optional policy comes from `inspectionTemplates.js`; report sealing
includes steps, media references, transcript and summary. `Kits/shared/evidence`
provides capture, recording, geolocation and SHA-256 audit utilities.
`inspectionReport.js` exports/imports ZIPs, validates manifests and renders PDFs.
Local time and optional clock comparisons are informational, not trusted signing.

`docs/source-manifest.json` records exact website source extraction hashes.
`agentConfig.ts`, `main.jsx` and the standalone server/build/test setup are adapters.
Keep the original engine behavior in sync when adopting upstream fixes. Do not
replace SDK media lifecycle handling with a parallel camera/room implementation.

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

Required/optional policy comes from `src/inspection/inspectionTemplates.ts`; report
sealing includes steps, media references, transcript and summary. `src/evidence`
provides capture, recording, geolocation and SHA-256 audit utilities.
`src/inspection/inspectionReport.ts` exports/imports ZIPs, validates manifests and renders PDFs.
Local time and optional clock comparisons are informational, not trusted signing.

## Where things are

| Folder | What is in it |
| --- | --- |
| `src/inspection` | The customer page, the inspector console, checklists, links and the report |
| `src/evidence` | Photos, recording, location, clock check, hashes and the audit trail; no framework |
| `src/agent` | The live session with the AI guide, on `mediasfu-reactjs` |
| `server` | Serves the built page and makes the one room request |

The browser code is bundled by esbuild. Node runs the server, the scripts and their
tests directly from TypeScript, so there is no build step for them (Node 22.18 or newer).

Leave camera, microphone and room handling to the SDK; a second camera or room
implementation beside it would compete for the same devices.

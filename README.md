# MediaSFU Remote Inspection Starter

**Send a link. Your customer points their phone at the item. An AI guide walks them through every required view and hands your inspector a sealed, verifiable evidence package.**

No app to install, no inspector on the call, and no evidence uploaded to anyone's cloud until your customer chooses to share it.

[Live demo](https://mediasfu.com/showcases/remote-inspection) · [What it does for your team](https://mediasfu.com/solutions/inspection) · [Get a free key](https://mediasfu.com/api-keys)

![The inspector console with a verified evidence package](docs/images/inspector-console.webp)

## Who it's for

| Use case | Built-in template | What the guide asks to see |
| --- | --- | --- |
| Insurance: vehicle damage | `motor-claim` | Whole vehicle, damage in context and close up, plate, dashboard/odometer, VIN, registration document |
| Insurance: property damage | `property-damage` | Property front, affected room, damage with a size reference, likely cause, damaged items |
| Warranty and returns | `warranty-check` | Product, model/serial plate (barcode optional), the fault, condition, proof of purchase |
| Field service pre-visit | `field-service` | Equipment, rating plate, fault indicator, connections, access route, safety hazards |
| Anything else | `general-visual` | Object overview, a useful detail, visible condition (or define your own) |

Templates are plain typed objects, so adding your own is a few lines (see [Customization](docs/customization.md)).

## What your inspector receives

One ZIP per inspection, which the included console opens and **verifies**:

- **Photos** of each step, plus an optional continuous local video recording
- **Step findings** from the AI guide (confirmed, unavailable or skipped)
- **Transcript** of the guided conversation
- **PDF report** for people, and a **JSON report** for systems
- **Integrity seal**: file hashes, a tamper-evident audit chain, and a case/session binding the console checks on import

The seal proves the package hasn't been altered since it was created. It doesn't prove who created it, establish legal authenticity or trusted time, or prove an AI finding is true. Treat AI findings as a first pass for a human reviewer.

**Add more when you need it:** [sign language](https://mediasfu.com/sign-language) (a 3D avatar signs what people say), [live translation](https://mediasfu.com/live-translation-api) in 50+ languages, [AI agents by web and phone](https://mediasfu.com/ai-agents) and [widgets](https://mediasfu.com/widgets/) for your website.

**Already meeting in Zoom, Teams or Google Meet?** [Meeting Assist](https://mediasfu.com/meeting-assist) adds live translation, captions and AI notes to the call you are in, with the Chrome extension or the MediaSFU app on Windows, Mac, Linux, iPhone and Android. Nobody else in the call installs anything. It's a separate MediaSFU product.

## How it works

```text
Inspector console ──► link / QR ──► customer opens it in a browser and consents
Customer browser  ──► this server's broker ──► MediaSFU rooms API (your keys stay server-side)
Customer browser ◄──► MediaSFU room + your AI pipeline (realtime voice + vision checks)
Camera / mic      ──► photos + optional recording ──► sealed ZIP, kept in the browser
Customer shares the ZIP through your channel ──► inspector console verifies it locally
```

Two pages ship in the box:

- **`/inspect/console`**: create links and review or verify packages (needs no credentials)
- **`/inspect?template=general-visual&case=DEMO-01`**: the customer's guided camera session

It is built from the inspection that runs on mediasfu.com, packaged with a small standalone server. More detail in [Architecture](docs/architecture.md).

## Quick start (5 minutes, no keys needed)

Requires Node.js 22.18 or newer.

```bash
git clone https://github.com/MediaSFU/starter-remote-inspection.git
cd starter-remote-inspection
npm ci
cp .env.example .env
npm run doctor     # checks your configuration (no network calls)
npm test
npm run dev        # builds once, then serves on http://localhost:3004
```

Open **http://localhost:3004/inspect/console**. You can generate links, review reports and verify ZIPs straight away. The AI guide switches on once you add your own MediaSFU account (next section).

`npm run dev` builds once; restart it after code changes, or use `npm run build` then `npm start`.

## Turn on the AI guide

1. **Create a sandbox API key** in your [MediaSFU dashboard](https://mediasfu.com/api-keys) and allow your app's origin.
2. **Add AI credentials on that same account**: a vision-capable realtime model, a vision-capable LLM, plus speech-to-text and text-to-speech. Each credential gets a nickname.
3. **Fill in `.env`:**

   | Variable | What it is |
   | --- | --- |
   | `MEDIASFU_API_USERNAME`, `MEDIASFU_API_KEY` | Your account and sandbox key. **Server only**, never sent to browsers |
   | `INSPECTION_REALTIME_NICKNAME` | Realtime voice model (must support vision) |
   | `INSPECTION_REALTIME_MODEL` | Optional: the live voice model to use when that credential is saved with another model |
   | `INSPECTION_LLM_NICKNAME` | Text LLM (must support vision) |
   | `INSPECTION_VISION_NICKNAME` | Vision model for explicit image checks |
   | `INSPECTION_STT_NICKNAME`, `INSPECTION_TTS_NICKNAME` | Speech-to-text and text-to-speech |
   | `INSPECTION_BROKER_ENABLED` | Set to `true` to let the server create inspection rooms |
   | `APP_ORIGIN` | Must exactly match the browser origin (`localhost` ≠ `127.0.0.1`) |

   Nicknames are public identifiers. **Never put a key in a nickname field.**
4. Run `npm run doctor`, then `npm run dev`, create a link in the console and start an inspection.

**Testing on a phone:** cameras need a secure context, so use HTTPS, or connect over USB with `adb reverse tcp:3004 tcp:3004` and open `http://localhost:3004` on the phone. A plain `http://<LAN-IP>` address won't get camera access.

## The customer experience

- The guide speaks each step and checks the live camera view.
- Opened on a computer, the page offers a QR code to continue on a phone. The choice stays with the customer.
- During the inspection the customer can pick another camera or microphone. If the new camera can't start, the current one stays on.
- **Save photo & ask AI** captures a still and asks the guide to confirm the step. Only an answer to such a check confirms it. **Save photo only** keeps evidence without claiming confirmation.
- A confirmed step moves on to the next. Customers can mark a view as unavailable, or skip optional ones.
- Required evidence comes from the template. If something required is missing, the report is marked **incomplete**, and **Finish** is always available.
- **Finish** ends the session, stops the camera and seals the report. Customers should **export the ZIP before closing the tab**, since nothing is stored server-side.

## Going to production

Before exposing this publicly, work through [Deployment](docs/deployment.md):

- [ ] HTTPS reverse proxy in front of the loopback Node server, with `APP_ORIGIN` set to your HTTPS origin
- [ ] Authenticated or signed invitations for creating sessions (origin checks aren't authentication)
- [ ] Persistent rate limits, quotas and idempotency storage (the bundled ones are in-memory and single-process)
- [ ] Keys in your secret manager, and logs without room secrets or signed links
- [ ] Your retention, consent and secure-delivery policy for evidence
- [ ] A real-device test pass on the phones and browsers you support ([Testing](docs/testing.md))

## Good to know

- **Runs in the browser.** It has no native app, live human inspector, cloud evidence archive or completion webhook yet.
- **Recordings live in browser memory**, so keep sessions short. Exported WebM recordings play in Chrome. Keep the original ZIP rather than transcoding it, because some decoders report timestamp warnings.
- **AI can be wrong.** Always have a person review findings and photos before a business decision.
- **Costs:** the source is free (MIT). Live MediaSFU sessions and your AI provider usage are billed to your accounts.

## More

| Guide | Covers |
| --- | --- |
| [Architecture](docs/architecture.md) | Browser, room and broker boundaries; evidence flow |
| [Deployment](docs/deployment.md) | HTTPS, credentials, access control, quotas |
| [Customization](docs/customization.md) | Templates, required evidence, AI pipeline nicknames |
| [Testing](docs/testing.md) | Automated tests and a real-session checklist |
| [Security](SECURITY.md) | Responsible disclosure and data-handling limits |

The whole project is TypeScript, checked with `strict`. `npm run typecheck` checks browser, server and scripts; `npm test` runs the page, evidence and broker tests, and opens a package made by the first version to prove that older cases still verify. CI also runs `doctor` and a production build, without live credentials.

[Kits and starters](https://mediasfu.com/kits) · [MediaSFU docs](https://mediasfu.com/docs/) · [Support](https://mediasfu.com/support)

MIT licensed.

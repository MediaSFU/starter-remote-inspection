# Testing, acceptance and cleanup

## Offline tests

```bash
npm ci
npm run verify:source
npm test
npm run doctor
npm run build
npm start
```

Open the console and generate a link. Test ZIP import with a **non-sensitive**
package you created. CI does not make rooms, capture devices or call AI providers.
Broker tests use fake upstream responses and verify credential isolation, origin
gates, request shape and concurrent idempotency. They do not prove a live account.

## Real-session acceptance on your own sandbox account

1. Configure credentials/nicknames, then open a general visual link on HTTPS or
   localhost. Use a mug or plain box, with no faces, private labels or documents.
2. Deny permissions once; verify an understandable error and no retry storm.
   Grant permissions and start a separate bounded session when ready.
3. Enable optional recording. Confirm camera/mic and recording indicators; save a
   photo and ask AI. Verify the finding and clear next-step transition. Save a photo
   only and verify it does not claim confirmation. Skip an optional step.
4. Finish and export the ZIP before refresh. Verify local tracks stop and the
   browser camera/mic indicators clear. Keep only sanitized room ID/time metadata
   for server cleanup checks; never save the room secret or account keys.
5. Import the ZIP in a second console context. Check photos, findings, chain/seal,
   manifest and recording playback. Modify a copied media file and verify failure.
6. Verify through your MediaSFU account/runtime tools that the owned room ended.
   A disconnected browser or missing history is not enough by itself. Do not end
   unrelated rooms. If cleanup is uncertain, inspect the owned room before retry.
7. Remove test exports from your own device once review/retention is complete.
   Stopping the Node process does not itself end a room already created upstream.

## Prior implementation evidence

On 18 October 2026 the website implementation completed a controlled desktop run
against staging: generated mug video/audio, real AI step checks, local recording,
ZIP export and second-context console verification. Local tracks ended and the
owned room was absent from controller and media runtime. Those private operational
receipts are not shipped in this public repository.

The extracted source manifest binds this implementation to that source snapshot.
The standalone broker is additionally contract-tested in this repository. Your
account/provider and physical-phone acceptance remain deployment-specific.

One Chrome VP9/Opus recording played in Chrome and decoded to the expected duration,
but FFmpeg emitted timestamp rounding warnings and an Opus packet warning. Universal
error-free archive interoperability is not claimed. Samsung rear camera/torch/zoom
are not certified by the generated desktop run.

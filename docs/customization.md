# Customize an inspection

Edit `src/inspection/inspectionTemplates.ts`; `types.ts` beside it describes a step.
Each template declares steps, prompts, required/optional policy and still capture.
Use specific observable requirements. Do not require a barcode for generic item
inspection; require identifiers only when the business scenario needs them.

Keep `inspectionRequirements.ts`, report verification and tests consistent with
the policy. Do not treat a saved still as an AI-confirmed step. A skipped required
step must stay incomplete in both customer export and inspector review.

AI model selection uses the public nicknames in `.env`. Add the actual credentials
through the MediaSFU dashboard on the API key owner's account, then rebuild. Use a
vision-capable model for image checks. There is no key management UI in this starter.

Names on customer links are display labels, not room participant names. Keep
backend participant `agent` or validate any replacement against the backend's
2–10 ASCII alphanumeric, leading-letter and reserved-name rules before a session.

If you change what the report holds or how it is hashed, keep
`src/inspection/evidencePackage.test.ts` passing: it opens a package written by the
first version, like the ones already in your customers' case files.

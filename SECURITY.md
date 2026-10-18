# Security

Do not disclose secrets, evidence ZIPs or customer recordings in public issues.
Use MediaSFU's [support channel](https://mediasfu.com/support) for private reports.

The starter is a browser MVP. Keys belong only in the server environment. Public
nickname identifiers are bundled; key values are not. Evidence stays in memory
until exported/shared. Browser storage is not an encrypted enterprise archive.

Report hashes and the audit chain detect internal inconsistency; they do not
authenticate the creator or prevent a malicious creator from manufacturing a
new report. Add independent signing/identity and trusted storage if required.

The included broker is loopback-only and off by default. Before public deployment
add admission/authentication and durable quotas as described in deployment.md.
Dependencies and supported provider behavior should be reviewed when updating.

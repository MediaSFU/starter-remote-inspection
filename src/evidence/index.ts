/**
 * Evidence capture:
 * stills with time, place and hash, a hash-chained audit log, camera controls
 * and an on-device evidence recording. Framework-free; no network calls
 * except the clock check against the page's own origin.
 */
export { sha256Hex, canonicalJson, dataUrlToBytes, blobToDataUrl } from './hash.ts';
export { AUDIT_SCHEMA, auditGenesis, createAuditLog, verifyAuditLog } from './auditLog.ts';
export type { AuditLog } from './auditLog.ts';
export { readGeolocation, describeGeo, checkClock } from './geo.ts';
export { captureStill, captureEvidenceStill } from './capture.ts';
export { startEvidenceRecording, canRecordEvidence, pickRecordingMimeType } from './recorder.ts';
export type { EvidenceRecorder } from './recorder.ts';
export { readCameraCapabilities, setTorch, setZoom, isRearCamera, isTouchDevice, isPhoneDevice, shouldFlipToRear } from './cameraControls.ts';
export type { CameraCapabilities, ZoomRange } from './cameraControls.ts';
export type { AuditEntry, CameraFacts, ClockCheck, EvidenceRecording, EvidenceStill, GeoReading, JsonValue } from './types.ts';

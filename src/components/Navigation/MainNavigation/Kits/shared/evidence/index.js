/**
 * Evidence capture shared by the MediaSFU kits (remote inspection, V-CIP):
 * stills with time, place and hash, a hash-chained audit log, camera controls
 * and an on-device evidence recording. Framework-free; no network calls
 * except the clock check against the page's own origin.
 */
export { sha256Hex, canonicalJson, dataUrlToBytes, blobToDataUrl } from './hash';
export { AUDIT_SCHEMA, auditGenesis, createAuditLog, verifyAuditLog } from './auditLog';
export { readGeolocation, describeGeo, checkClock } from './geo';
export { captureStill, captureEvidenceStill } from './capture';
export { startEvidenceRecording, canRecordEvidence, pickRecordingMimeType } from './recorder';
export { readCameraCapabilities, setTorch, setZoom, isRearCamera, isTouchDevice, shouldFlipToRear } from './cameraControls';

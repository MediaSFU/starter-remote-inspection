/** The facts of one location reading, or the reason there is none. */
export interface GeoFix {
  status: 'ok';
  at: string;
  lat: number;
  lng: number;
  accuracyM: number;
  altitudeM?: number;
  altitudeAccuracyM?: number;
  headingDeg?: number;
  speedMps?: number;
}
export interface NoGeo {
  status: 'denied' | 'timeout' | 'unavailable' | 'unsupported' | 'declined';
  at: string;
}
export type GeoReading = GeoFix | NoGeo;

export interface ClockFix {
  status: 'ok';
  source: 'http-date';
  serverTime: string;
  deviceOffsetMs: number;
  roundTripMs: number;
}
export type ClockCheck = ClockFix | { status: 'unsupported' | 'unavailable' };

export type CaptureMethod = 'takePhoto' | 'grabFrame' | 'videoFrame';

export interface CameraFacts {
  facingMode: string | null;
  zoom: number | null;
  torch: boolean | null;
}

/** A still and what evidence needs to know about it. */
export interface EvidenceStill {
  capturedAt: string;
  sha256: string;
  blob: Blob;
  mimeType: string;
  bytes: number;
  width: number;
  height: number;
  method: CaptureMethod;
  camera: CameraFacts;
}

/** What the recorder hands over when it stops. `error` is set when it stopped early. */
export interface EvidenceRecording {
  blob: Blob;
  startedAt: string;
  endedAt: string;
  mimeType: string;
  bytes: number;
  sha256: string;
  error?: string;
}

/** Anything that JSON can hold; `undefined` values are left out. */
export type JsonValue = string | number | boolean | null | undefined | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export interface AuditEntry {
  seq: number;
  type: string;
  at: string;
  detail: JsonValue;
  prev: string;
  hash: string;
}

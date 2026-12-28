// Camera features that browsers have and TypeScript's own list does not name yet.
interface MediaTrackCapabilities {
  torch?: boolean | boolean[];
  zoom?: { min: number; max: number; step?: number };
}
interface MediaTrackSettings {
  torch?: boolean;
  zoom?: number;
}
interface MediaTrackConstraintSet {
  torch?: boolean;
  zoom?: number;
}
interface ImageCapture {
  takePhoto(): Promise<Blob>;
  grabFrame(): Promise<ImageBitmap>;
}
interface Window {
  ImageCapture?: new (track: MediaStreamTrack) => ImageCapture;
  webkitAudioContext?: typeof AudioContext;
}
interface NavigatorUAData {
  readonly mobile: boolean;
}
interface Navigator {
  readonly userAgentData?: NavigatorUAData;
}

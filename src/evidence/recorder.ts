import { sha256Hex } from './hash.ts';
import type { EvidenceRecording } from './types.ts';

/**
 * Evidence recording on the customer's device. It records a canvas that
 * redraws the live preview, so it keeps going when the camera flips (the room
 * swaps the track underneath), and burns a clock and the case reference into
 * the corner of every frame. Mic audio is mixed in when there is a track.
 */

const MIME_CANDIDATES = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
  'video/mp4;codecs=avc1,mp4a',
  'video/mp4',
];

export function pickRecordingMimeType(isSupported?: (type: string) => boolean): string {
  const check = isSupported || ((type: string) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported?.(type));
  return MIME_CANDIDATES.find((type) => check(type)) || '';
}

export function canRecordEvidence(): boolean {
  return typeof MediaRecorder !== 'undefined'
    && typeof HTMLCanvasElement !== 'undefined'
    && typeof HTMLCanvasElement.prototype.captureStream === 'function';
}

function stampText(label: string, now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  return label ? `${stamp}  ${label}` : stamp;
}

export interface RecordingOptions {
  /** The live preview; read again for every frame. */
  getVideoElement?: () => HTMLVideoElement | null | undefined;
  /** The microphone in use; read again after a change. */
  getAudioTrack?: () => MediaStreamTrack | null | undefined;
  label?: string;
  fps?: number;
  maxWidth?: number;
  videoBitsPerSecond?: number;
  onError?: (reason: string) => void;
}

export interface EvidenceRecorder {
  readonly startedAt: string;
  readonly mimeType: string;
  /** Call after a camera flip or mic change so the new mic track is used. */
  refreshAudio(): void;
  stop(): Promise<EvidenceRecording>;
}

export function startEvidenceRecording({
  getVideoElement,
  getAudioTrack,
  label = '',
  fps = 15,
  maxWidth = 960,
  videoBitsPerSecond = 700000,
  onError,
}: RecordingOptions = {}): EvidenceRecorder {
  if (!canRecordEvidence()) throw new Error('Recording is not supported in this browser.');
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 480;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Recording is not supported in this browser.');
  const stream = canvas.captureStream(fps);
  let audioTrack: MediaStreamTrack | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let audioContext: AudioContext | null = null;
  let destination: MediaStreamAudioDestinationNode | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let finished = false;
  let recorder: MediaRecorder;
  const cleanup = () => {
    clearInterval(timer);
    source?.disconnect();
    stream.getTracks().forEach((track) => track.stop());
    audioContext?.close().catch(() => {});
  };
  const attachAudio = () => {
    if (finished) return;
    const next = getAudioTrack?.();
    const live = next?.readyState === 'live' ? next : null;
    if (live === audioTrack) return;
    // The recorder's track set must stay fixed after start. Swap the source
    // feeding this destination instead of replacing a MediaRecorder track.
    if (!audioContext || !destination) return;
    const replacement = live ? audioContext.createMediaStreamSource(new MediaStream([live])) : null;
    replacement?.connect(destination);
    source?.disconnect();
    source = replacement;
    audioTrack = live;
    audioContext.resume().catch(() => {});
  };

  const draw = () => {
    const video = getVideoElement?.();
    if (video && video.videoWidth && video.videoHeight) {
      const scale = Math.min(1, maxWidth / Math.max(video.videoWidth, video.videoHeight));
      const width = Math.round(video.videoWidth * scale);
      const height = Math.round(video.videoHeight * scale);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      context.drawImage(video, 0, 0, width, height);
    } else {
      context.fillStyle = '#060a13';
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
    const text = stampText(label, new Date());
    context.font = '600 14px Inter, system-ui, sans-serif';
    const textWidth = context.measureText(text).width;
    context.fillStyle = 'rgba(6,10,19,0.72)';
    context.fillRect(8, canvas.height - 30, textWidth + 16, 22);
    context.fillStyle = '#e8eef6';
    context.fillText(text, 16, canvas.height - 14);
  };
  const mimeType = pickRecordingMimeType();
  const chunks: Blob[] = [];
  const startedAt = new Date().toISOString();
  let resolveResult: (recording: EvidenceRecording) => void;
  let rejectResult: (reason: unknown) => void;
  const result = new Promise<EvidenceRecording>((resolve, reject) => { resolveResult = resolve; rejectResult = reject; });
  // An automatic error/stop can precede the consumer calling stop().
  result.catch(() => {});
  let interruption: string | null = null;
  const finish = async () => {
    if (finished) return;
    finished = true;
    cleanup();
    try {
      const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || 'video/webm' });
      resolveResult({ blob, startedAt, endedAt: new Date().toISOString(), mimeType: blob.type,
        bytes: blob.size, sha256: await sha256Hex(blob), ...(interruption ? { error: interruption } : {}) });
    } catch (error) { rejectResult(error); }
  };
  try {
    const AudioContextType = window.AudioContext || window.webkitAudioContext;
    if (AudioContextType) {
      audioContext = new AudioContextType();
      destination = audioContext.createMediaStreamDestination();
      destination.stream.getAudioTracks().forEach((track) => stream.addTrack(track));
      attachAudio();
    } else {
      // Legacy browsers can record the initial microphone, but cannot swap it.
      const initial = getAudioTrack?.();
      if (initial?.readyState === 'live') stream.addTrack(initial.clone());
    }
    draw();
    timer = setInterval(draw, Math.round(1000 / fps));
    recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), videoBitsPerSecond });
    recorder.ondataavailable = (event) => { if (event.data && event.data.size) chunks.push(event.data); };
    recorder.onerror = (event) => {
      const reason = (event as Event & { error?: DOMException }).error?.name || 'RecordingError';
      interruption = reason;
      onError?.(reason);
    };
    recorder.onstop = finish;
    recorder.start(1000);
  } catch (error) {
    finished = true;
    cleanup();
    throw error;
  }
  let stopRequested = false;
  return Object.freeze({
    startedAt,
    mimeType: recorder.mimeType || mimeType || 'video/webm',
    refreshAudio: attachAudio,
    stop() {
      if (!stopRequested && !finished) {
        stopRequested = true;
        // An inactive recorder may still have its final data/stop events queued.
        if (recorder.state !== 'inactive') recorder.stop();
      }
      return result;
    },
  });
}

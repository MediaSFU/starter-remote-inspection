import { webcrypto } from 'node:crypto';
import { TextEncoder } from 'node:util';
import { Blob as NodeBlob } from 'node:buffer';
import { fake } from '../testing.ts';
import { startEvidenceRecording } from './recorder.ts';
import type { RecordingOptions } from './recorder.ts';

interface FakeTrack {
  kind: 'audio' | 'video';
  readyState: 'live';
  stop: jest.Mock;
  clone: jest.Mock;
}
const track = (kind: FakeTrack['kind']): FakeTrack => ({ kind, readyState: 'live', stop: jest.fn(), clone: jest.fn(() => track(kind)) });

let recorders: Recorder[];
let contexts: Context[];
let canvasTrack: FakeTrack;
let audioTrack: FakeTrack | null;

class Stream {
  tracks: FakeTrack[];
  constructor(tracks: FakeTrack[] = []) { this.tracks = [...tracks]; }
  getTracks() { return [...this.tracks]; }
  getAudioTracks() { return this.tracks.filter((t) => t.kind === 'audio'); }
  addTrack(t: FakeTrack) { this.tracks.push(t); }
  removeTrack(t: FakeTrack) { this.tracks = this.tracks.filter((v) => v !== t); }
}
class Context {
  destination = { stream: new Stream([track('audio')]) };
  sources: { stream: Stream; connect: jest.Mock; disconnect: jest.Mock }[] = [];
  state = 'running';
  constructor() { contexts.push(this); }
  createMediaStreamDestination() { return this.destination; }
  createMediaStreamSource(stream: Stream) { const node = { stream, connect: jest.fn(), disconnect: jest.fn() }; this.sources.push(node); return node; }
  resume() { return Promise.resolve(); }
  close() { this.state = 'closed'; return Promise.resolve(); }
}
class Recorder {
  static isTypeSupported() { return true; }
  stream: Stream;
  initialTracks: FakeTrack[] = [];
  state = 'inactive';
  mimeType = 'video/webm';
  ondataavailable?: (event: { data: NodeBlob }) => void;
  onerror?: (event: { error: { name: string } }) => void;
  onstop?: () => void;
  constructor(stream: Stream) { this.stream = stream; recorders.push(this); }
  start() { this.state = 'recording'; this.initialTracks = this.stream.getTracks(); }
  stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new NodeBlob(['recorded media']) }); this.onstop?.(); }
}

beforeEach(() => {
  jest.useFakeTimers();
  recorders = []; contexts = []; canvasTrack = track('video'); audioTrack = track('audio');
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
  Object.assign(globalThis, { TextEncoder, Blob: NodeBlob, MediaStream: Stream, MediaRecorder: Recorder });
  Object.assign(window, { AudioContext: Context });
  HTMLCanvasElement.prototype.captureStream = jest.fn(() => fake<MediaStream>(new Stream([canvasTrack])));
  HTMLCanvasElement.prototype.getContext = fake<HTMLCanvasElement['getContext']>(
    jest.fn(() => ({ drawImage: jest.fn(), fillRect: jest.fn(), fillText: jest.fn(), measureText: () => ({ width: 80 }) })),
  );
});
afterEach(() => { jest.restoreAllMocks(); jest.clearAllTimers(); jest.useRealTimers(); });
const begin = (extra: RecordingOptions = {}) => startEvidenceRecording({
  getVideoElement: () => fake<HTMLVideoElement>({ videoWidth: 640, videoHeight: 480 }),
  getAudioTrack: () => (audioTrack ? fake<MediaStreamTrack>(audioTrack) : null),
  ...extra,
});
/** The one made most recently. */
const only = <T>(list: T[]): T => {
  expect(list).toHaveLength(1);
  return list[0]!;
};

test('refreshing the same microphone keeps the MediaRecorder track set unchanged', async () => {
  const input = audioTrack!;
  const recording = begin();
  const recorder = only(recorders);
  recording.refreshAudio(); recording.refreshAudio();
  expect(recorder.stream.getTracks()).toEqual(recorder.initialTracks);
  await recording.stop();
  expect(input.stop).not.toHaveBeenCalled();
  expect(jest.getTimerCount()).toBe(0);
});

test('replacing the microphone reconnects audio without replacing recorder tracks', async () => {
  const input = audioTrack!;
  const recording = begin();
  audioTrack = track('audio');
  recording.refreshAudio();
  expect(only(recorders).stream.getTracks()).toEqual(only(recorders).initialTracks);
  expect(only(contexts).sources).toHaveLength(2);
  expect(only(contexts).sources[0]?.disconnect).toHaveBeenCalled();
  await recording.stop();
  expect(input.stop).not.toHaveBeenCalled();
  expect(audioTrack.stop).not.toHaveBeenCalled();
  expect(only(contexts).state).toBe('closed');
});

test('a microphone arriving late uses the existing stable destination', async () => {
  audioTrack = null;
  const recording = begin();
  audioTrack = track('audio');
  recording.refreshAudio();
  expect(only(recorders).stream.getTracks()).toEqual(only(recorders).initialTracks);
  const first = recording.stop();
  expect(recording.stop()).toBe(first);
  expect((await first).bytes).toBeGreaterThan(0);
});

test('recorder errors preserve partial bytes and expose interruption after automatic stop', async () => {
  const onError = jest.fn();
  const recording = begin({ onError });
  const recorder = only(recorders);
  recorder.onerror?.({ error: { name: 'UnknownError' } });
  recorder.stop();
  const result = await recording.stop();
  expect(result.error).toBe('UnknownError');
  expect(result.bytes).toBeGreaterThan(0);
  expect(onError).toHaveBeenCalledWith('UnknownError');
  expect(jest.getTimerCount()).toBe(0);
});

test('startup failure releases only owned capture resources', () => {
  const input = audioTrack!;
  Object.assign(globalThis, { MediaRecorder: class extends Recorder { override start() { throw new Error('NotSupportedError'); } } });
  expect(() => begin()).toThrow('NotSupportedError');
  expect(canvasTrack.stop).toHaveBeenCalledTimes(1);
  expect(input.stop).not.toHaveBeenCalled();
  expect(only(contexts).state).toBe('closed');
  expect(jest.getTimerCount()).toBe(0);
});

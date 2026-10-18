/* global globalThis */
import { webcrypto } from 'crypto';
import { TextEncoder } from 'util';
import { Blob as NodeBlob } from 'buffer';
import { startEvidenceRecording } from './recorder';

let recorders;
let contexts;
let canvasTrack;
let audioTrack;
const track = (kind) => ({ kind, readyState: 'live', stop: jest.fn(), clone: jest.fn(() => track(kind)) });
class Stream {
  constructor(tracks = []) { this.tracks = [...tracks]; }
  getTracks() { return [...this.tracks]; }
  getAudioTracks() { return this.tracks.filter((t) => t.kind === 'audio'); }
  addTrack(t) { this.tracks.push(t); }
  removeTrack(t) { this.tracks = this.tracks.filter((v) => v !== t); }
}
class Context {
  constructor() { contexts.push(this); this.destination = { stream: new Stream([track('audio')]) }; this.sources = []; this.state = 'running'; }
  createMediaStreamDestination() { return this.destination; }
  createMediaStreamSource(stream) { const node = { stream, connect: jest.fn(), disconnect: jest.fn() }; this.sources.push(node); return node; }
  resume() { return Promise.resolve(); }
  close() { this.state = 'closed'; return Promise.resolve(); }
}
class Recorder {
  static isTypeSupported() { return true; }
  constructor(stream) { this.stream = stream; this.state = 'inactive'; this.mimeType = 'video/webm'; recorders.push(this); }
  start() { this.state = 'recording'; this.initialTracks = this.stream.getTracks(); }
  stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new NodeBlob(['recorded media']) }); this.onstop?.(); }
}

beforeEach(() => {
  jest.useFakeTimers();
  recorders = []; contexts = []; canvasTrack = track('video'); audioTrack = track('audio');
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
  globalThis.TextEncoder = TextEncoder;
  globalThis.Blob = NodeBlob;
  globalThis.MediaStream = Stream;
  globalThis.MediaRecorder = Recorder;
  window.AudioContext = Context;
  HTMLCanvasElement.prototype.captureStream = jest.fn(() => new Stream([canvasTrack]));
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: jest.fn(), fillRect: jest.fn(), fillText: jest.fn(), measureText: () => ({ width: 80 }) });
});
afterEach(() => { jest.restoreAllMocks(); jest.clearAllTimers(); jest.useRealTimers(); });
const begin = (extra = {}) => startEvidenceRecording({ getVideoElement: () => ({ videoWidth: 640, videoHeight: 480 }), getAudioTrack: () => audioTrack, ...extra });

test('refreshing the same microphone keeps the MediaRecorder track set unchanged', async () => {
  const input = audioTrack;
  const recording = begin();
  const recorder = recorders[0];
  recording.refreshAudio(); recording.refreshAudio();
  expect(recorder.stream.getTracks()).toEqual(recorder.initialTracks);
  await recording.stop();
  expect(input.stop).not.toHaveBeenCalled();
  expect(jest.getTimerCount()).toBe(0);
});

test('replacing the microphone reconnects audio without replacing recorder tracks', async () => {
  const input = audioTrack;
  const recording = begin();
  audioTrack = track('audio');
  recording.refreshAudio();
  expect(recorders[0].stream.getTracks()).toEqual(recorders[0].initialTracks);
  expect(contexts[0].sources).toHaveLength(2);
  expect(contexts[0].sources[0].disconnect).toHaveBeenCalled();
  await recording.stop();
  expect(input.stop).not.toHaveBeenCalled();
  expect(audioTrack.stop).not.toHaveBeenCalled();
  expect(contexts[0].state).toBe('closed');
});

test('a microphone arriving late uses the existing stable destination', async () => {
  audioTrack = null;
  const recording = begin();
  audioTrack = track('audio');
  recording.refreshAudio();
  expect(recorders[0].stream.getTracks()).toEqual(recorders[0].initialTracks);
  const first = recording.stop();
  expect(recording.stop()).toBe(first);
  expect((await first).bytes).toBeGreaterThan(0);
});

test('recorder errors preserve partial bytes and expose interruption after automatic stop', async () => {
  const onError = jest.fn();
  const recording = begin({ onError });
  const recorder = recorders[0];
  recorder.onerror?.({ error: { name: 'UnknownError' } });
  recorder.stop();
  const result = await recording.stop();
  expect(result.error).toBe('UnknownError');
  expect(result.bytes).toBeGreaterThan(0);
  expect(onError).toHaveBeenCalledWith('UnknownError');
  expect(jest.getTimerCount()).toBe(0);
});

test('startup failure releases only owned capture resources', () => {
  const input = audioTrack;
  globalThis.MediaRecorder = class extends Recorder { start() { throw new Error('NotSupportedError'); } };
  expect(() => begin()).toThrow('NotSupportedError');
  expect(canvasTrack.stop).toHaveBeenCalledTimes(1);
  expect(input.stop).not.toHaveBeenCalled();
  expect(contexts[0].state).toBe('closed');
  expect(jest.getTimerCount()).toBe(0);
});

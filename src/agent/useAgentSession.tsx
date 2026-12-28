/**
 * AgentUnified – Unified AI Agent Widget Component
 *
 * Merges business logic from AgentsVoice + AgentsMultimodal into a single
 * component with a modern pre-session flow and support for voice-only,
 * camera-only, or combined modes.
 *
 * Key changes from originals:
 *   - Pre-session screen replaces auto-connect / welcome modal
 *   - Camera-only mode supported (user types, vision pipeline runs)
 *   - Text input sends to pipeline via socket (fixes /help bug)
 *   - Simplified config (widgetConfig overrides only, no dev model selectors)
 *   - Modern orb + split-panel UI
 *   - All pipeline/socket/AEC business logic preserved exactly
 */

/**
 * useAgentSession — the web agent engine without any UI.
 *
 * Extracted from mediasfu-widgets/widget-agent AgentUnified.tsx (the widget's
 * tested engine: room join, data buffer start, pipeline events, PCM/encoded
 * playback, WebRTC output routing). The site renders its own faces on top,
 * the way a customer building a custom agent UI would: the widget's display
 * is not in the way.
 *
 * Keep behaviour changes in step with the widget copy.
 */
import React, { useState, useEffect, useRef, useCallback } from "react";
import type { Socket } from "socket.io-client";
import {
  toggleAudio,
  toggleVideo,
  disconnectRoom,
  cameraOps,
  selectMicrophone,
} from "./useAudioVideoSDK.ts";
import MediaSFUHandler, { type MediaSFUHandlerProps } from "./MediaSFUHandler.tsx";
import {
  AUDIO_PLAYBACK_EDGE_FADE_SECONDS,
  getAudioPlaybackEnvelope,
} from "./audioPlaybackEnvelope.ts";
import {
  isWebRtcAgentOutputActive,
  preferWebRtcAgentOutput,
} from "./agentOutputRouting.ts";
import { withRealtimeInstructions } from "./realtimeInstructions.ts";
import { switchToNextCamera, pickCamera, cameraSwitchMessage, listVideoInputs, isPhoneLike, type CameraSwitchResult } from "./cameraSwitch.ts";

export interface WidgetConfig {
  [key: string]: any;
}

// ─── Types ──────────────────────────────────────────────────────

type SessionPhase = "presession" | "connecting" | "active" | "ended";
type StartMode = "voice" | "vision" | "both";
export type IdleStyle = "orb" | "card" | "glass" | "welcome";

export interface AgentSessionOptions {
  baseUrl: string;
  credentials: { apiUserName: string; apiKey: string };
  widgetConfig?: WidgetConfig;
  onDisconnect?: () => void;
  darkMode?: boolean;
  agentName?: string;
  showBranding?: boolean;
  mode?: "voice" | "multimodal";
  idleStyle?: IdleStyle;
  sessionToken?: string;
  /** The line shown on connect. Faces word it for what they actually offer
   *  (the widget default mentions typing, which a voice-only face has not). */
  connectGreeting?: string;
  /** What the face offers. Engine hints only mention what exists. */
  capabilities?: { camera?: boolean; text?: boolean };
  /** Camera time per vision burst before the camera pauses. 0 keeps the
   *  camera on for the whole session (inspections). Defaults to 5 s. */
  visionBurstMs?: number;
  /** When the media server's vision model may look on its own: "continuous"
   *  (every frame), "smart" (scene changes, with a cooldown) or "manual" (only
   *  explicit checks and spoken turns that need the image). Unset keeps the
   *  server's default. */
  visionTrigger?: "continuous" | "smart" | "manual";
  /** The route on your server that creates the room. */
  roomPath?: string;
  /** Ends the session after this long (default 15 minutes). */
  sessionLimitMs?: number;
  /** The proxy refused the room (a daily limit, say) or couldn't be reached. */
  onRoomError?: (message: string, status: number) => void;
}

type EncodedSocketAudio =
  | string
  | ArrayBuffer
  | Uint8Array
  | { type?: string; data?: number[] };

type QueuedAudioPlayback =
  | { kind: "encoded"; audio: string }
  | {
      kind: "pcm16";
      audio: EncodedSocketAudio;
      sampleRate?: number;
      streaming?: boolean;
    };

type StreamingPlaybackEnvelope = {
  node: GainNode;
  generation: number;
  endAt: number;
  sealed: boolean;
};

type PcmJitterBufferState = {
  key: string;
  chunks: Uint8Array[];
  byteLength: number;
  sampleRate: number;
  started: boolean;
  startTimer: ReturnType<typeof setTimeout> | null;
};

const STREAM_INITIAL_BUFFER_MS = 120;
const STREAM_MAX_START_WAIT_MS = 220;

// ─── Helpers ────────────────────────────────────────────────────

function postToParent(_type: string, _payload: Record<string, unknown> = {}) {
  // This page hosts the engine directly; there is no parent frame.
}

function intelligent(text: string): boolean {
  return (
    text !== "It." &&
    text !== "" &&
    text !== "No speech recognized." &&
    text !== "ASR processing failed." &&
    text !== "Sorry, I didn't catch that." &&
    text !== "Sorry, I didn't get that." &&
    text !== "Sorry, I could not understand that."
  );
}

function hasKnowledgeBinding(widgetConfig?: WidgetConfig): boolean {
  const knowledgeBase = widgetConfig?.knowledgeBase || {};
  return Boolean(
    widgetConfig?.knowledgeResourceId ||
      knowledgeBase.resourceId ||
      (knowledgeBase.enabled && (widgetConfig?.knowledgeResourceType || knowledgeBase.resourceType))
  );
}

async function fetchKnowledgeContext(
  baseUrl: string,
  sessionToken: string | undefined,
  query: string
): Promise<string> {
  if (!sessionToken || !query.trim()) return "";

  const response = await fetch(`${baseUrl.replace(/\/$/, "")}/v1/widget/knowledge-search`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionToken, query, limit: 4 }),
  });

  if (!response.ok) return "";
  const data = await response.json().catch(() => ({}));
  return typeof data.context === "string" ? data.context.trim() : "";
}

function withKnowledgeContext(text: string, context: string): string {
  if (!context) return text;

  return [
    text,
    "Relevant knowledge base context:",
    context,
    "Use the knowledge base context when it is relevant. Do not mention it unless it helps answer the user.",
  ].join("\n\n");
}

function formatRelativeTime(ts: number): string {
  const diff = Math.floor((Date.now() - ts) / 1000);
  if (diff < 10) return "just now";
  if (diff < 60) return `${diff}s ago`;
  const mins = Math.floor(diff / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ago`;
}

// ─── Pipeline config ────────────────────────────────────────────

const SESSION_DURATION = 15 * 60 * 1000; // 15 minutes

type RuntimeBlock = Record<string, any> & {
  pipeline: string[];
  ttsParams?: Record<string, any>;
};

type RuntimeConfig = {
  audio: RuntimeBlock;
  vision: RuntimeBlock;
};

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function runtimeObject(value: unknown): Record<string, any> {
  return isPlainObject(value) ? value : {};
}

function firstNonEmptyString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function mergeRuntimeObjects(...values: unknown[]): Record<string, any> {
  return values.reduce<Record<string, any>>((merged, value) => {
    if (isPlainObject(value)) Object.assign(merged, value);
    return merged;
  }, {});
}

function hasUsableValue(value: unknown): boolean {
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (isPlainObject(value)) return Object.keys(value).length > 0;
  return value !== undefined && value !== null;
}

function hasExplicitRuntimeConfig(widgetConfig?: WidgetConfig): boolean {
  if (!widgetConfig) return false;
  const keys = [
    "sttNickName",
    "llmNickName",
    "textLlmNickName",
    "visionLlmNickName",
    "visionLLMNickName",
    "visionLlmNickname",
    "visionLLMNickname",
    "ttsNickName",
    "voiceId",
    "speechEngine",
    "realtimeNickName",
    "realtimeProvider",
    "realtimeModel",
    "realtimeUrl",
    "realtimeParams",
    "audioConfig",
    "visionConfig",
    "audio",
    "vision",
  ];
  const record = widgetConfig as Record<string, unknown>;
  return keys.some((key) => {
    if (key === "speechEngine") {
      return firstNonEmptyString(record[key]).toLowerCase() === "realtime";
    }
    return hasUsableValue(record[key]);
  });
}

function pipelineIncludes(value: unknown, stage: string): boolean {
  return Array.isArray(value) && value.some((item) => String(item).trim() === stage);
}

function normalizePipeline(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return [...fallback];
  const normalized = value
    .map((item) => String(item).trim())
    .filter(Boolean);
  return normalized.length > 0 ? normalized : [...fallback];
}

function createDefaultRuntimeConfig(useDemoDefaults = true): RuntimeConfig {
  const audio: RuntimeBlock = {
    format: "wav",
    channels: 1,
    sampleRate: 16000,
    denoise: {
      enable: true,
      highpass: 200,
      lowpass: 3000,
      detectSilence: true,
      silenceThreshold: -35,
      silenceDuration: 0.25,
      silenceMinDuration: 0.25,
      pauseOnSilence: true,
    },
    pipeline: ["stt", "ttllm", "tts"],
    ttsParams: { voiceId: "", voice: "" },
    returnAudioFormat: "base64",
    returnAll: true,
  };
  const vision: RuntimeBlock = {
    fps: 0.5,
    pipeline: ["visionllm", "tts"],
    ttsParams: { voiceId: "", voice: "" },
    returnAudioFormat: "base64",
    returnAll: true,
  };

  if (useDemoDefaults) {
    audio.sttNickName = "demoGoogleSTT";
    audio.llmNickName = "demoGeminiLLM";
    audio.ttsNickName = "demoGoogleTTS";
    vision.llmNickName = "demoGeminiLLM";
    vision.ttsNickName = "demoGoogleTTS";
  }

  return { audio, vision };
}

const config = createDefaultRuntimeConfig(true);

// Realtime agents greet first, as mediasfu-ai-agents does: a short pause after
// capture starts so the model session is settled, then one spoken line.
const READY_GREETING_DELAY_MS = 550;
const MAX_READY_GREETING_CHARS = 220;

// ─── Streaming text (ported from mediasfu-ai-agents useNativeAgentRuntime) ──
// Realtime models send a reply as a run of updates. Some are deltas (append),
// many are cumulative snapshots (replace). Each belongs to one response, and a
// new turn must never merge into the previous one. Without these rules the
// greeting, the reply and every snapshot of it were stitched into one line.

type TextStreamState = { text: string; updatedAt: number; key: string };

const TEXT_STREAM_WINDOW_MS = 12000;
/* The conversation keeps the latest messages only; a long session never grows
   the list (or the chat face) without bound. mediasfu-ai-agents keeps 80. */
const MAX_CHAT_MESSAGES = 60;

const realtimeTextStreamKey = (payload: any): string =>
  String(
    payload?.responseId ||
      payload?.response_id ||
      payload?.itemId ||
      payload?.item_id ||
      payload?.turnId ||
      payload?.turn_id ||
      payload?.eventId ||
      payload?.event_id ||
      payload?.id ||
      ""
  ).trim();

const isRealtimeDeltaPayload = (payload: any): boolean => {
  const eventType = [payload?.eventType, payload?.type, payload?.event, payload?.name]
    .map((v) => String(v || "").toLowerCase())
    .join(" ");
  return Boolean(
    payload?.delta !== undefined ||
      payload?.delta_text !== undefined ||
      eventType.includes(".delta") ||
      eventType.includes("delta")
  );
};

// ─── Component ──────────────────────────────────────────────────

export function useAgentSession({
  baseUrl,
  credentials,
  widgetConfig,
  onDisconnect,
  darkMode: initialDarkMode = true,
  agentName,
  showBranding = true,
  mode = "multimodal",
  idleStyle = "orb",
  sessionToken,
  connectGreeting,
  capabilities,
  visionBurstMs = 5000,
  visionTrigger,
  roomPath,
  sessionLimitMs = SESSION_DURATION,
  onRoomError,
}: AgentSessionOptions) {
  const canUseCamera = capabilities?.camera !== false;
  const canType = capabilities?.text !== false;
  // ── Phase state machine ─────────────────────────────────────
  const [phase, setPhase] = useState<SessionPhase>("presession");
  // Agent voice level for custom faces: every playback source goes through
  // this analyser on its way to the speakers.
  const outputAnalyser = useRef<AnalyserNode | null>(null);
  const getOutputNode = (ctx: AudioContext): AudioNode => {
    if (!outputAnalyser.current || outputAnalyser.current.context !== ctx) {
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.6;
      analyser.connect(ctx.destination);
      outputAnalyser.current = analyser;
    }
    return outputAnalyser.current;
  };
  const startModeRef = useRef<StartMode>("voice");
  const readyGreetingSent = useRef(false);
  const readyGreetingText = useRef("");
  const readyGreetingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Core refs (from AgentsMultimodal — preserved exactly) ───
  const socket = useRef<Socket | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioUnlocked = useRef<boolean>(false);
  const isAudioPlaying = useRef<boolean>(false);
  const audioQueue = useRef<QueuedAudioPlayback[]>([]);
  const audioQueueDraining = useRef<boolean>(false);
  const activeAudioSources = useRef<Set<AudioBufferSourceNode>>(new Set());
  const activeAudioSourceGains = useRef<Map<AudioBufferSourceNode, GainNode>>(new Map());
  const streamingPlaybackEnvelope = useRef<StreamingPlaybackEnvelope | null>(null);
  const streamingPlaybackComplete = useRef<boolean>(false);
  const playbackCursor = useRef<number>(0);
  const playbackGeneration = useRef<number>(0);
  const playbackMutedMic = useRef<boolean>(false);
  const streamedAudioPending = useRef<boolean>(false);
  const streamedAudioResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastStreamedAudioAt = useRef<number>(0);
  const realtimeAudioAccumulator = useRef<{
    key: string;
    bytes: Uint8Array | null;
    updatedAt: number;
  }>({ key: "", bytes: null, updatedAt: 0 });
  const pcmJitterBuffer = useRef<PcmJitterBufferState | null>(null);
  const agentTextStream = useRef<TextStreamState>({ text: "", updatedAt: 0, key: "" });
  const userTextStream = useRef<TextStreamState>({ text: "", updatedAt: 0, key: "" });
  const socketListenerCleanup = useRef<(() => void) | null>(null);

  const micOn = useRef<boolean>(false);
  const tempMicOn = useRef<boolean>(false);
  const doAEC = useRef<boolean>(true);
  const roomConnected = useRef<boolean>(false);
  const autoCaptureTriggered = useRef<boolean>(false);
  const agentRoom = useRef<string>("");
  const lastCaptureToggleRef = useRef<number>(0);
  const voicePipelineConfirmed = useRef<boolean>(false);
  const realtimeVoiceMode = useRef<boolean>(false);
  const webRtcOutputActive = useRef<boolean>(false);
  const sessionTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Source parameters (MediaSFU SDK) ────────────────────────
  const sourceParameters = useRef<Record<string, any>>({});
  const [sourceChanged, setSourceChanged] = useState<number>(0);
  const updateSourceParameters = useCallback((data: Record<string, any>) => {
    sourceParameters.current = data;
    setSourceChanged((prev) => prev + 1);
  }, []);

  const showRoomDetails = useRef<MediaSFUHandlerProps>({
    action: "create",
    name: "agent",
    sourceParameters: sourceParameters.current,
    updateSourceParameters,
  });

  // ── UI states ───────────────────────────────────────────────
  const [isCapturing, setIsCapturing] = useState<boolean>(false);
  // Timers and socket callbacks read these, so they must not be stale
  // render-time copies of state.
  const isCapturingRef = useRef<boolean>(false);
  isCapturingRef.current = isCapturing;
  const captureStartInFlight = useRef<boolean>(false);
  const [transcript, setTranscript] = useState<string>("");
  const [videoOn, setVideoOn] = useState<boolean>(false);
  const [showRoom, setShowRoom] = useState<boolean>(false);
  const [isDarkMode, setIsDarkMode] = useState<boolean>(initialDarkMode);
  const [animate, setAnimate] = useState<boolean>(false);
  const selfVideoRef = useRef<HTMLVideoElement | null>(null);
  const audioLevel = useRef<number>(0);

  // ── Chat ────────────────────────────────────────────────────
  const [chatMessages, setChatMessages] = useState<
    { sender: string; message: string; timestamp: number }[]
  >([]);
  const [chatInput, setChatInput] = useState<string>("");
  const chatBoxRef = useRef<HTMLDivElement | null>(null);

  // ── Toast ───────────────────────────────────────────────────
  const [toast, setToast] = useState<string>("");
  const [toastType, setToastType] = useState<"error" | "success" | "info">(
    "info"
  );
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Periodic tick — refreshes relative timestamps & cooldown UI ──
  const [, setTick] = useState(0);

  // ── Vision time management ──────────────────────────────────
  const totalVisionTime = useRef<number>(0);
  const sessionVisionTime = useRef<number>(0);
  const disableVision = useRef<boolean>(false);
  const sessionTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const visionTimeLimitPerCapture = visionBurstMs; // 5s per burst by default; 0 = no burst limit
  const visionTimeLimitTotal = 0; // 0 = unlimited

  // ── Vision caption overlay ──────────────────────────────────
  const [visionCaption, setVisionCaption] = useState<string>("");
  const visionCaptionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Mic alert tracking ──────────────────────────────────────
  const lastMicAlert = useRef<number>(0);

  // ═══════════════════════════════════════════════════════════════
  // AUDIO PLAYBACK — preserved exactly from AgentsMultimodal
  // ═══════════════════════════════════════════════════════════════

  const unlockAudioContext = async () => {
    if (!audioContextRef.current) audioContextRef.current = new AudioContext();
    if (audioContextRef.current.state === "suspended") {
      try {
        await audioContextRef.current.resume();
        audioUnlocked.current = true;
      } catch (e) {
        console.error("AudioContext unlock failed:", e);
      }
    }
  };

  const showToast = useCallback(
    (message: string, type: "error" | "success" | "info" = "info") => {
      setToast(message);
      setToastType(type);
      if (toastTimer.current) clearTimeout(toastTimer.current);
      toastTimer.current = setTimeout(() => setToast(""), 4000);
    },
    []
  );

  const pushMsg = (sender: string, message: string) =>
    setChatMessages((prev) => [...prev, { sender, message, timestamp: Date.now() }].slice(-MAX_CHAT_MESSAGES));

  const normalizeMessageText = (value: unknown): string =>
    typeof value === "string" ? value.trim() : "";

  const compactMessageText = (value: string): string =>
    value.replace(/\s+/g, " ").trim().toLowerCase();

  const joinTextFragment = (current: string, fragment: string): string => {
    const next = normalizeMessageText(fragment);
    if (!next) return current;
    if (!current) return next;
    if (next.startsWith(current)) return next;
    if (current.endsWith(next)) return current;
    // A snapshot that begins with the tail of the current text (it started
    // after something else was already on the line) extends it, not repeats it.
    for (let size = Math.min(current.length, next.length - 1); size >= 4; size -= 1) {
      if (next.startsWith(current.slice(current.length - size))) {
        return current + next.slice(size);
      }
    }
    const needsSpace =
      !/[\s([{'"“‘]$/.test(current) && !/^[\s.,!?;:;)\]}]/.test(next);
    return `${current}${needsSpace ? " " : ""}${next}`;
  };

  const upsertStreamingMessage = (
    sender: string,
    fragment: string,
    streamRef: React.MutableRefObject<TextStreamState>,
    options: { prefix?: string; payload?: any } = {}
  ) => {
    const text = normalizeMessageText(fragment);
    if (!text) return;

    const now = Date.now();
    const streamKey = realtimeTextStreamKey(options.payload) || sender;
    const hadActiveStream =
      Boolean(streamRef.current.text) &&
      now - streamRef.current.updatedAt < TEXT_STREAM_WINDOW_MS &&
      (!streamRef.current.key || streamRef.current.key === streamKey || streamKey === sender);
    // Deltas append; a snapshot of the whole reply so far replaces.
    const shouldAppend =
      hadActiveStream &&
      (isRealtimeDeltaPayload(options.payload) || text.length <= streamRef.current.text.length + 80);
    const mergedText = shouldAppend ? joinTextFragment(streamRef.current.text, text) : text;
    const displayText = `${options.prefix || ""}${mergedText}`;

    streamRef.current = { text: mergedText, updatedAt: now, key: streamKey };

    setChatMessages((prev) => {
      if (!hadActiveStream) {
        return [...prev, { sender, message: displayText, timestamp: now }].slice(-MAX_CHAT_MESSAGES);
      }
      const updated = [...prev];
      for (let index = updated.length - 1; index >= 0; index -= 1) {
        const earlier = updated[index];
        if (earlier?.sender === sender) {
          updated[index] = { ...earlier, message: displayText, timestamp: now };
          return updated;
        }
      }
      return [...updated, { sender, message: displayText, timestamp: now }].slice(-MAX_CHAT_MESSAGES);
    });
  };

  const readPayloadString = (data: any, path: string): string => {
    const value = path.split(".").reduce<any>((current, key) => current?.[key], data);
    return normalizeMessageText(value);
  };

  const payloadSignalText = (data: any, paths: string[]): string =>
    paths
      .map((path) => readPayloadString(data, path).toLowerCase())
      .filter(Boolean)
      .join(" ");

  const isRealtimeTextPayload = (data: any): boolean => {
    const eventType = String(data?.eventType || data?.type || "")
      .trim()
      .toLowerCase();
    const outputFormat = String(data?.outputFormat || "")
      .trim()
      .toLowerCase();
    return Boolean(
      data?.realtime === true ||
        data?.ttsStreamChunk === true ||
        data?.partial === true ||
        data?.isFinal === false ||
        data?.final === false ||
        outputFormat === "s16le" ||
        eventType.includes("response.") ||
        eventType.includes(".delta") ||
        eventType.includes("delta") ||
        streamedAudioPending.current ||
        Date.now() - lastStreamedAudioAt.current < 8000
    );
  };

  const inferTextPayloadRole = (data: any): "user" | "agent" | "" => {
    const roleSignals = payloadSignalText(data, [
      "role",
      "speaker",
      "sender",
      "source",
      "from",
      "origin",
      "speakerType",
      "participantRole",
      "message.role",
      "item.role",
      "event.role",
    ]);

    if (/\b(user|caller|customer|human|participant|client|member|input)\b/.test(roleSignals)) {
      return "user";
    }
    if (/\b(agent|assistant|ai|bot|model|response|output)\b/.test(roleSignals)) {
      return "agent";
    }

    const eventType = payloadSignalText(data, ["eventType", "type", "event", "name"]);
    const compactEventType = eventType.replace(/[\s._:-]+/g, "");
    if (
      eventType.includes("input_audio") ||
      eventType.includes("input.transcription") ||
      eventType.includes("input_transcription") ||
      compactEventType.includes("inputtranscription") ||
      eventType.includes("user.transcript") ||
      eventType.includes("speech_final")
    ) {
      return "user";
    }
    if (
      eventType.includes("response.") ||
      eventType.includes("response_") ||
      eventType.includes("output_transcription") ||
      compactEventType.includes("outputtranscription") ||
      eventType.includes("assistant") ||
      eventType.includes("agent")
    ) {
      return "agent";
    }

    const transcript = normalizeMessageText(data?.transcript);
    const text = normalizeMessageText(data?.text);
    if (
      data?.realtime === true &&
      transcript &&
      text &&
      compactMessageText(transcript) === compactMessageText(text)
    ) {
      // Realtime input transcriptions are emitted as both transcript and text;
      // only explicit response/agent signals above should turn that into Agent.
      return "user";
    }

    return "";
  };

  const updateVisionCaption = (text: string) => {
    setVisionCaption(text);
    if (visionCaptionTimer.current) clearTimeout(visionCaptionTimer.current);
    visionCaptionTimer.current = setTimeout(() => setVisionCaption(""), 8000);
  };

  const appendResolvedTextMessage = (
    sender: "You" | "Agent",
    message: string,
    realtimePayload: boolean,
    options: { vision?: boolean } = {},
    payload: any = null
  ) => {
    const text = normalizeMessageText(message);
    if (!text) return;

    if (sender === "You") {
      if (!intelligent(text)) return;
      agentTextStream.current = { text: "", updatedAt: 0, key: "" };
      setTranscript(text);
      if (realtimePayload) {
        upsertStreamingMessage("You", text, userTextStream, { payload });
      } else {
        pushMsg("You", text);
      }
      return;
    }

    // The spoken greeting is already on screen as the first message; its own
    // transcript (and every partial of it) is not a new turn.
    if (readyGreetingText.current) {
      const said = compactMessageText(text);
      const greeting = compactMessageText(readyGreetingText.current);
      if (said && greeting.startsWith(said)) {
        if (said === greeting) readyGreetingText.current = "";
        return;
      }
      readyGreetingText.current = "";
    }

    userTextStream.current = { text: "", updatedAt: 0, key: "" };
    const prefix = options.vision ? "\u{1F441}\uFE0F " : "";
    if (options.vision) updateVisionCaption(text);
    if (realtimePayload) {
      upsertStreamingMessage("Agent", text, agentTextStream, { prefix, payload });
      const eventType = String(payload?.eventType || payload?.type || "").toLowerCase();
      if (
        payload?.isFinal === true ||
        payload?.final === true ||
        eventType.endsWith(".done") ||
        eventType.includes("completed")
      ) {
        agentTextStream.current = { text: "", updatedAt: 0, key: "" };
      }
    } else {
      pushMsg("Agent", prefix ? prefix + text : text);
    }
  };

  const handlePipelineTextPayload = (
    data: any,
    options: { vision?: boolean } = {}
  ) => {
    const text = normalizeMessageText(data?.text);
    const transcript = normalizeMessageText(data?.transcript);
    const realtimePayload = isRealtimeTextPayload(data);
    const role = inferTextPayloadRole(data);

    if (role === "user") {
      appendResolvedTextMessage("You", transcript || text, realtimePayload, {}, data);
      return;
    }

    if (role === "agent") {
      appendResolvedTextMessage("Agent", text || transcript, realtimePayload, options, data);
      return;
    }

    if (transcript && (!text || compactMessageText(transcript) !== compactMessageText(text))) {
      appendResolvedTextMessage("You", transcript, realtimePayload, {}, data);
    }

    if (text) {
      appendResolvedTextMessage("Agent", text, realtimePayload, options, data);
    } else if (transcript && !text && !realtimePayload) {
      appendResolvedTextMessage("You", transcript, realtimePayload, {}, data);
    }
  };

  const buildKnowledgeAugmentedMessage = useCallback(
    async (text: string) => {
      if (!hasKnowledgeBinding(widgetConfig)) return text;

      try {
        const context = await fetchKnowledgeContext(baseUrl, sessionToken, text);
        return withKnowledgeContext(text, context);
      } catch (error) {
        console.warn("[widget-agent] Knowledge retrieval failed:", error);
        return text;
      }
    },
    [baseUrl, sessionToken, widgetConfig]
  );

  const clearStreamedAudioPending = () => {
    streamedAudioPending.current = false;
    if (streamedAudioResetTimer.current) {
      clearTimeout(streamedAudioResetTimer.current);
      streamedAudioResetTimer.current = null;
    }
  };

  const markStreamedAudioPending = () => {
    streamedAudioPending.current = true;
    streamingPlaybackComplete.current = false;
    lastStreamedAudioAt.current = Date.now();
    if (streamedAudioResetTimer.current) {
      clearTimeout(streamedAudioResetTimer.current);
    }
    streamedAudioResetTimer.current = setTimeout(() => {
      streamedAudioPending.current = false;
      streamedAudioResetTimer.current = null;
    }, 8000);
  };

  const resetPcmJitterBuffer = () => {
    const current = pcmJitterBuffer.current;
    if (current?.startTimer) clearTimeout(current.startTimer);
    pcmJitterBuffer.current = null;
  };

  const decodeBase64Bytes = (base64: string): Uint8Array => {
    const byteCharacters = atob(base64);
    return Uint8Array.from(byteCharacters, (char) => char.charCodeAt(0));
  };

  const normalizeSocketAudio = (
    audio: EncodedSocketAudio | null | undefined
  ): Uint8Array | null => {
    if (!audio) return null;
    if (typeof audio === "string") {
      return decodeBase64Bytes(audio);
    }
    if (audio instanceof ArrayBuffer) {
      return new Uint8Array(audio);
    }
    if (ArrayBuffer.isView(audio)) {
      return new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength);
    }
    if (
      typeof audio === "object" &&
      Array.isArray((audio as { data?: number[] }).data)
    ) {
      return Uint8Array.from((audio as { data: number[] }).data);
    }
    return null;
  };

  const decodeQueuedAudio = async (
    item: QueuedAudioPlayback
  ): Promise<AudioBuffer | null> => {
    if (!audioContextRef.current) audioContextRef.current = new AudioContext();
    const audioContext = audioContextRef.current;

    if (item.kind === "encoded") {
      const byteArray = decodeBase64Bytes(item.audio);
      const audioData = byteArray.buffer.slice(
        byteArray.byteOffset,
        byteArray.byteOffset + byteArray.byteLength
      ) as ArrayBuffer;
      return audioContext.decodeAudioData(audioData);
    }

    const pcmBytes = normalizeSocketAudio(item.audio);
    if (!pcmBytes || pcmBytes.byteLength < 2) return null;

    const sampleRate =
      Number.isFinite(Number(item.sampleRate)) && Number(item.sampleRate) > 0
        ? Number(item.sampleRate)
        : 24000;
    const frameCount = Math.floor(pcmBytes.byteLength / 2);
    const audioBuffer = audioContext.createBuffer(1, frameCount, sampleRate);
    const channelData = audioBuffer.getChannelData(0);
    const view = new DataView(
      pcmBytes.buffer,
      pcmBytes.byteOffset,
      pcmBytes.byteLength
    );

    for (let index = 0; index < frameCount; index += 1) {
      channelData[index] = view.getInt16(index * 2, true) / 32768;
    }

    return audioBuffer;
  };

  const finishAgentPlaybackIfIdle = async (
    generation = playbackGeneration.current
  ) => {
    if (generation !== playbackGeneration.current) return;
    if (audioQueueDraining.current || audioQueue.current.length > 0) {
      return;
    }

    if (streamingPlaybackComplete.current) {
      const envelope = streamingPlaybackEnvelope.current;
      const audioContext = audioContextRef.current;
      if (envelope && audioContext && !envelope.sealed) {
        const endAt = Math.max(audioContext.currentTime, envelope.endAt);
        const { fadeOutStartAt } = getAudioPlaybackEnvelope(
          audioContext.currentTime,
          endAt
        );
        envelope.node.gain.setValueAtTime(1, fadeOutStartAt);
        envelope.node.gain.linearRampToValueAtTime(0, endAt);
        envelope.sealed = true;
      }
      streamingPlaybackComplete.current = false;
    }
    if (activeAudioSources.current.size > 0) return;

    if (streamingPlaybackEnvelope.current?.generation === generation) {
      try {
        streamingPlaybackEnvelope.current.node.disconnect();
      } catch {
        /* already disconnected */
      }
      streamingPlaybackEnvelope.current = null;
    }

    isAudioPlaying.current = false;
    playbackCursor.current = 0;
    setAnimate(false);

    if (playbackMutedMic.current) {
      playbackMutedMic.current = false;
      tempMicOn.current = false;
      try {
        await toggleAudio({ sourceParameters: sourceParameters.current });
      } catch (error) {
        console.warn("[widget-agent] Failed to restore mic after playback:", error);
      }
    }
  };

  const beginAgentPlayback = async (generation: number) => {
    if (generation !== playbackGeneration.current) return false;
    isAudioPlaying.current = true;
    setAnimate(true);

    // Realtime speech stays full duplex. Browser/WebRTC AEC needs the mic
    // track to remain live so users can barge in without capture gaps.
    if (
      micOn.current &&
      doAEC.current &&
      !realtimeVoiceMode.current &&
      !playbackMutedMic.current
    ) {
      playbackMutedMic.current = true;
      tempMicOn.current = true;
      try {
        await toggleAudio({ sourceParameters: sourceParameters.current });
      } catch (error) {
        playbackMutedMic.current = false;
        tempMicOn.current = false;
        console.warn("[widget-agent] Failed to mute mic during playback:", error);
      }
    }

    return generation === playbackGeneration.current;
  };

  const scheduleAudioBuffer = async (
    audioBuffer: AudioBuffer,
    generation: number,
    streamingPcm: boolean
  ) => {
    if (!audioContextRef.current) return;
    const canPlay = await beginAgentPlayback(generation);
    if (!canPlay || !audioContextRef.current) return;

    const audioContext = audioContextRef.current;
    const source = audioContext.createBufferSource();
    source.buffer = audioBuffer;

    const startAt = Math.max(
      playbackCursor.current || 0,
      audioContext.currentTime + 0.02
    );
    const endAt = startAt + audioBuffer.duration;
    let gainNode: GainNode;
    if (streamingPcm) {
      const currentEnvelope = streamingPlaybackEnvelope.current;
      if (
        currentEnvelope &&
        currentEnvelope.generation === generation &&
        !currentEnvelope.sealed
      ) {
        currentEnvelope.endAt = Math.max(currentEnvelope.endAt, endAt);
        gainNode = currentEnvelope.node;
      } else {
        gainNode = audioContext.createGain();
        const { fadeInEndAt } = getAudioPlaybackEnvelope(startAt, endAt);
        gainNode.gain.setValueAtTime(0, startAt);
        gainNode.gain.linearRampToValueAtTime(1, fadeInEndAt);
        gainNode.connect(getOutputNode(audioContext));
        streamingPlaybackEnvelope.current = {
          node: gainNode,
          generation,
          endAt,
          sealed: false,
        };
      }
    } else {
      gainNode = audioContext.createGain();
      const envelope = getAudioPlaybackEnvelope(startAt, endAt);
      gainNode.gain.setValueAtTime(0, startAt);
      gainNode.gain.linearRampToValueAtTime(1, envelope.fadeInEndAt);
      gainNode.gain.setValueAtTime(1, envelope.fadeOutStartAt);
      gainNode.gain.linearRampToValueAtTime(0, endAt);
      gainNode.connect(getOutputNode(audioContext));
    }
    source.connect(gainNode);
    activeAudioSources.current.add(source);
    activeAudioSourceGains.current.set(source, gainNode);
    playbackCursor.current = endAt;

    source.onended = () => {
      activeAudioSources.current.delete(source);
      activeAudioSourceGains.current.delete(source);
      if (streamingPlaybackEnvelope.current?.node !== gainNode) {
        try {
          gainNode.disconnect();
        } catch {
          /* already disconnected */
        }
      }
      void finishAgentPlaybackIfIdle(generation);
    };

    try {
      source.start(startAt);
    } catch (error) {
      activeAudioSources.current.delete(source);
      activeAudioSourceGains.current.delete(source);
      console.warn("[widget-agent] Failed to schedule audio chunk:", error);
      void finishAgentPlaybackIfIdle(generation);
    }
  };

  const drainAudioQueue = async () => {
    if (audioQueueDraining.current) return;
    audioQueueDraining.current = true;
    const generation = playbackGeneration.current;

    try {
      while (
        audioQueue.current.length > 0 &&
        generation === playbackGeneration.current
      ) {
        const item = audioQueue.current.shift();
        if (!item) continue;
        const audioBuffer = await decodeQueuedAudio(item);
        if (!audioBuffer || generation !== playbackGeneration.current) continue;
        await scheduleAudioBuffer(
          audioBuffer,
          generation,
          item.kind === "pcm16" && item.streaming === true
        );
      }
    } catch (error) {
      console.error("[widget-agent] Failed to drain audio queue:", error);
    } finally {
      audioQueueDraining.current = false;
      if (
        audioQueue.current.length > 0 &&
        generation === playbackGeneration.current
      ) {
        void drainAudioQueue();
      } else {
        void finishAgentPlaybackIfIdle(generation);
      }
    }
  };

  const resetAudioPlayback = (
    options: { restoreMic?: boolean } = { restoreMic: true }
  ) => {
    playbackGeneration.current += 1;
    audioQueue.current = [];
    audioQueueDraining.current = false;
    playbackCursor.current = audioContextRef.current?.currentTime || 0;
    realtimeAudioAccumulator.current = { key: "", bytes: null, updatedAt: 0 };
    resetPcmJitterBuffer();
    agentTextStream.current = { text: "", updatedAt: 0, key: "" };
    userTextStream.current = { text: "", updatedAt: 0, key: "" };
    clearStreamedAudioPending();

    const audioContext = audioContextRef.current;
    const stopAt = audioContext
      ? audioContext.currentTime + AUDIO_PLAYBACK_EDGE_FADE_SECONDS
      : 0;
    if (audioContext) {
      new Set(activeAudioSourceGains.current.values()).forEach((gainNode) => {
        try {
          gainNode.gain.cancelScheduledValues(audioContext.currentTime);
          gainNode.gain.setValueAtTime(gainNode.gain.value, audioContext.currentTime);
          gainNode.gain.linearRampToValueAtTime(0, stopAt);
        } catch {
          /* source stop below remains authoritative */
        }
      });
    }

    activeAudioSources.current.forEach((source) => {
      try {
        source.stop(stopAt || undefined);
      } catch {
        /* already stopped */
      }
    });
    activeAudioSources.current.clear();
    activeAudioSourceGains.current.clear();
    if (streamingPlaybackEnvelope.current) {
      const staleEnvelope = streamingPlaybackEnvelope.current;
      setTimeout(() => {
        try {
          staleEnvelope.node.disconnect();
        } catch {
          /* already disconnected */
        }
      }, Math.ceil(AUDIO_PLAYBACK_EDGE_FADE_SECONDS * 1000) + 2);
      streamingPlaybackEnvelope.current = null;
    }
    streamingPlaybackComplete.current = false;

    isAudioPlaying.current = false;
    setAnimate(false);

    if (playbackMutedMic.current) {
      playbackMutedMic.current = false;
      tempMicOn.current = false;
      if (options.restoreMic !== false) {
        void toggleAudio({ sourceParameters: sourceParameters.current }).catch((error) => {
          console.warn("[widget-agent] Failed to restore mic after reset:", error);
        });
      }
    }
  };

  const queueAudioPlayback = (item: QueuedAudioPlayback) => {
    audioQueue.current.push(item);
    void drainAudioQueue();
  };

  async function playQueuedBase64(base64: string) {
    queueAudioPlayback({ kind: "encoded", audio: base64 });
  }

  async function playQueuedPcm16(
    audio: EncodedSocketAudio,
    sampleRate?: number,
    streaming = false
  ) {
    queueAudioPlayback({ kind: "pcm16", audio, sampleRate, streaming });
  }

  const flushPcmJitterBuffer = (expectedKey?: string) => {
    const current = pcmJitterBuffer.current;
    if (!current || (expectedKey && current.key !== expectedKey)) return;

    if (current.startTimer) {
      clearTimeout(current.startTimer);
      current.startTimer = null;
    }
    if (current.chunks.length === 0) return;

    const combined = new Uint8Array(current.byteLength);
    let offset = 0;
    current.chunks.forEach((chunk) => {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    });
    current.chunks = [];
    current.byteLength = 0;
    current.started = true;
    void playQueuedPcm16(combined, current.sampleRate, true);
  };

  const queueStreamedPcm16 = (
    data: any,
    audio: Uint8Array,
    requestedSampleRate?: number
  ) => {
    const sampleRate =
      Number.isFinite(Number(requestedSampleRate)) && Number(requestedSampleRate) > 0
        ? Number(requestedSampleRate)
        : 24000;
    const key = realtimeAudioKey(data) || "default-stream";
    let current = pcmJitterBuffer.current;

    if (current && (current.key !== key || current.sampleRate !== sampleRate)) {
      flushPcmJitterBuffer(current.key);
      resetPcmJitterBuffer();
      current = null;
    }

    if (!current) {
      current = {
        key,
        chunks: [],
        byteLength: 0,
        sampleRate,
        started: false,
        startTimer: null,
      };
      pcmJitterBuffer.current = current;
    }

    if (current.started) {
      void playQueuedPcm16(audio, sampleRate);
      return;
    }

    current.chunks.push(audio);
    current.byteLength += audio.byteLength;
    const bufferedMs = (current.byteLength / (sampleRate * 2)) * 1000;
    const isFinalChunk = data?.isFinalChunk === true || data?.isFinal === true;
    if (isFinalChunk) streamingPlaybackComplete.current = true;

    if (isFinalChunk || bufferedMs >= STREAM_INITIAL_BUFFER_MS) {
      flushPcmJitterBuffer(key);
      return;
    }

    if (!current.startTimer) {
      current.startTimer = setTimeout(() => {
        flushPcmJitterBuffer(key);
      }, STREAM_MAX_START_WAIT_MS);
    }
  };

  const bytesStartWith = (value: Uint8Array, prefix: Uint8Array): boolean => {
    if (prefix.byteLength > value.byteLength) return false;
    for (let index = 0; index < prefix.byteLength; index += 1) {
      if (value[index] !== prefix[index]) return false;
    }
    return true;
  };

  const realtimeAudioKey = (data: any): string =>
    String(
      data?.responseId ||
        data?.response_id ||
        data?.itemId ||
        data?.item_id ||
        data?.turnId ||
        data?.turn_id ||
        data?.id ||
        ""
    );

  const getRealtimePcmDelta = (
    data: any,
    audioPayload: EncodedSocketAudio
  ): Uint8Array | null => {
    const bytes = normalizeSocketAudio(audioPayload);
    if (!bytes || bytes.byteLength < 2) return null;

    const now = Date.now();
    const key = realtimeAudioKey(data);
    const previous = realtimeAudioAccumulator.current;
    const sameStream =
      previous.bytes &&
      now - previous.updatedAt < 8000 &&
      (!key || !previous.key || key === previous.key);

    if (sameStream && previous.bytes) {
      if (bytes.byteLength === previous.bytes.byteLength && bytesStartWith(bytes, previous.bytes)) {
        previous.updatedAt = now;
        return null;
      }
      if (bytes.byteLength > previous.bytes.byteLength && bytesStartWith(bytes, previous.bytes)) {
        const delta = bytes.slice(previous.bytes.byteLength);
        realtimeAudioAccumulator.current = {
          key: key || previous.key,
          bytes,
          updatedAt: now,
        };
        return delta.byteLength >= 2 ? delta : null;
      }
    }

    realtimeAudioAccumulator.current = { key, bytes, updatedAt: now };
    return bytes;
  };

  const handleSocketAudioPayload = (
    data: any,
    options: { suppressIfStreaming?: boolean } = {}
  ) => {
    if (webRtcOutputActive.current) return;
    const audioPayload = data?.audio ?? data?.audioBuffer;
    if (!audioPayload) return;

    const outputFormat = String(data?.outputFormat || "").trim().toLowerCase();
    const isChunkEvent =
      data?.ttsStreamChunk === true ||
      String(data?.eventType || "").trim().toLowerCase() ===
        "response.audio.delta";
    const isPcm16 = outputFormat === "s16le";

    if (isChunkEvent) {
      markStreamedAudioPending();
      const delta = getRealtimePcmDelta(data, audioPayload as EncodedSocketAudio);
      if (delta) {
        queueStreamedPcm16(data, delta, Number(data?.sampleRate) || undefined);
      }
      return;
    }

    const recentlyStreamedAudio =
      streamedAudioPending.current ||
      Date.now() - lastStreamedAudioAt.current < 8000;
    if (options.suppressIfStreaming && recentlyStreamedAudio) {
      flushPcmJitterBuffer();
      resetPcmJitterBuffer();
      clearStreamedAudioPending();
      streamingPlaybackComplete.current = true;
      void finishAgentPlaybackIfIdle();
      return;
    }

    if (isPcm16) {
      markStreamedAudioPending();
      const delta = getRealtimePcmDelta(data, audioPayload as EncodedSocketAudio);
      if (delta) {
        void playQueuedPcm16(delta, Number(data?.sampleRate) || undefined, true);
      }
      return;
    }

    if (typeof audioPayload === "string") {
      void playQueuedBase64(audioPayload);
      return;
    }

    const normalizedAudio = normalizeSocketAudio(
      audioPayload as EncodedSocketAudio
    );
    if (normalizedAudio) {
      void playQueuedPcm16(
        normalizedAudio,
        Number(data?.sampleRate) || undefined
      );
    }
  };

  // ═══════════════════════════════════════════════════════════════
  // PIPELINE CONFIG UPDATE — builds mode-aware config
  // ═══════════════════════════════════════════════════════════════

  /**
   * Returns a config object tailored to the current startMode:
   *  - "voice"  → { audio } only (no vision block)
   *  - "vision" → { audio, vision } (vision needs audio for TTS output)
   *  - "both"   → { audio, vision }
   *
   * widgetConfig overrides (credentials, voiceId, systemPrompt, extra)
   * are applied to the relevant blocks.
   */
  const buildRuntimeConfig = () => {
    const widgetRecord = (widgetConfig || {}) as Record<string, unknown>;
    const audioSource = runtimeObject(widgetRecord.audioConfig || widgetRecord.audio);
    const visionSource = runtimeObject(widgetRecord.visionConfig || widgetRecord.vision);
    const agentProfileSource = runtimeObject(widgetRecord.agentProfile);
    const useDemoDefaults = !hasExplicitRuntimeConfig(widgetConfig);
    const freshConfig = createDefaultRuntimeConfig(useDemoDefaults);
    config.audio = freshConfig.audio;
    config.vision = freshConfig.vision;

    const applyRuntimeFields = (
      target: Record<string, any>,
      source: Record<string, any>,
      keys: string[]
    ) => {
      for (const key of keys) {
        if (hasUsableValue(source[key])) target[key] = source[key];
      }
    };

    applyRuntimeFields(config.audio, audioSource, [
      "format",
      "channels",
      "sampleRate",
      "chunkDuration",
      "maxUtteranceDuration",
      "bargeInMinSpeechMs",
      "interruptOnSpeech",
      "returnAudioFormat",
      "returnAll",
    ]);
    applyRuntimeFields(config.vision, visionSource, [
      "fps",
      "returnAudioFormat",
      "returnAll",
    ]);

    if (isPlainObject(audioSource.denoise)) {
      config.audio.denoise = { ...(config.audio.denoise || {}), ...audioSource.denoise };
    }
    if (Array.isArray(audioSource.pipeline)) {
      config.audio.pipeline = normalizePipeline(audioSource.pipeline, config.audio.pipeline);
    }
    if (Array.isArray(visionSource.pipeline)) {
      config.vision.pipeline = normalizePipeline(visionSource.pipeline, config.vision.pipeline);
    }

    const audioParams = runtimeObject(audioSource.ttsParams);
    const visionParams = runtimeObject(visionSource.ttsParams);
    const sttNickName = firstNonEmptyString(widgetRecord.sttNickName, audioSource.sttNickName);
    const llmNickName = firstNonEmptyString(widgetRecord.llmNickName, audioSource.llmNickName);
    const visionLlmNickName = firstNonEmptyString(
      widgetRecord.visionLlmNickName,
      widgetRecord.visionLLMNickName,
      widgetRecord.visionLlmNickname,
      widgetRecord.visionLLMNickname,
      visionSource.llmNickName,
      visionSource.visionLlmNickName,
      visionSource.visionLLMNickName,
      llmNickName
    );
    const ttsNickName = firstNonEmptyString(
      widgetRecord.ttsNickName,
      audioSource.ttsNickName,
      visionSource.ttsNickName
    );
    const resolvedVoiceId = firstNonEmptyString(
      widgetRecord.voiceId,
      audioParams.voiceId,
      audioParams.voice,
      visionParams.voiceId,
      visionParams.voice
    );
    const realtimeParams = mergeRuntimeObjects(audioSource.realtimeParams, widgetRecord.realtimeParams);
    const speechEngine = firstNonEmptyString(widgetRecord.speechEngine, audioSource.speechEngine);
    const realtimeProvider = firstNonEmptyString(
      widgetRecord.realtimeProvider,
      audioSource.realtimeProvider
    );
    const realtimeModel = firstNonEmptyString(widgetRecord.realtimeModel, audioSource.realtimeModel);
    const realtimeUrl = firstNonEmptyString(widgetRecord.realtimeUrl, audioSource.realtimeUrl);
    const realtimeNickName = firstNonEmptyString(
      widgetRecord.realtimeNickName,
      audioSource.realtimeNickName
    );
    const textLlmNickName = firstNonEmptyString(
      widgetRecord.textLlmNickName,
      audioSource.textLlmNickName,
      widgetRecord.fallbackLlmNickName,
      audioSource.fallbackLlmNickName,
      widgetRecord.classicLlmNickName,
      audioSource.classicLlmNickName
    );
    const realtimeMode =
      speechEngine.toLowerCase() === "realtime" ||
      pipelineIncludes(config.audio.pipeline, "realtime") ||
      Boolean(realtimeNickName || realtimeUrl || realtimeProvider || realtimeModel);

    if (sttNickName) config.audio.sttNickName = sttNickName;
    if (llmNickName) config.audio.llmNickName = llmNickName;
    if (visionLlmNickName) config.vision.llmNickName = visionLlmNickName;
    if (ttsNickName) {
      config.audio.ttsNickName = ttsNickName;
      config.vision.ttsNickName = ttsNickName;
    }

    const mergedSttParams = mergeRuntimeObjects(audioSource.sttParams, widgetRecord.sttParams);
    const mergedLlmParams = mergeRuntimeObjects(audioSource.llmParams, widgetRecord.llmParams);
    const mergedTtsParams = mergeRuntimeObjects(audioParams, widgetRecord.ttsParams);
    if (Object.keys(mergedSttParams).length > 0) config.audio.sttParams = mergedSttParams;
    if (Object.keys(mergedLlmParams).length > 0) config.audio.llmParams = mergedLlmParams;
    if (Object.keys(mergedTtsParams).length > 0) {
      config.audio.ttsParams = { ...(config.audio.ttsParams || {}), ...mergedTtsParams };
      config.vision.ttsParams = { ...(config.vision.ttsParams || {}), ...mergedTtsParams };
    }
    if (resolvedVoiceId) {
      config.audio.ttsParams = { ...(config.audio.ttsParams || {}), voiceId: resolvedVoiceId, voice: resolvedVoiceId };
      config.vision.ttsParams = { ...(config.vision.ttsParams || {}), voiceId: resolvedVoiceId, voice: resolvedVoiceId };
    }

    if (realtimeMode) {
      const audioConfig = config.audio as any;
      if (realtimeUrl && realtimeParams.endpoint === undefined) {
        realtimeParams.endpoint = realtimeUrl;
      }
      if (realtimeModel && realtimeParams.model === undefined) {
        realtimeParams.model = realtimeModel;
      }

      audioConfig.speechEngine = "realtime";
      audioConfig.pipeline = ["realtime", "return"] as string[];
      audioConfig.realtimeLLM = true;
      audioConfig.realtimeAgent = true;
      audioConfig.realtimeSpeech = true;
      audioConfig.realtimeNickName = realtimeNickName;
      if (textLlmNickName) audioConfig.textLlmNickName = textLlmNickName;
      audioConfig.realtimeProvider = realtimeProvider;
      audioConfig.realtimeModel = realtimeModel;
      audioConfig.realtimeUrl = realtimeUrl;
      audioConfig.realtimeParams = realtimeParams;

      delete audioConfig.sttNickName;
      delete audioConfig.llmNickName;
      delete audioConfig.ttsNickName;
      delete audioConfig.sttParams;
      delete audioConfig.llmParams;
      delete audioConfig.ttsParams;
      // As mediasfu-ai-agents sends it: the realtime nickname doubles as the
      // LLM nickname, and the classic denoise stage stays out of realtime audio.
      if (realtimeNickName) audioConfig.llmNickName = realtimeNickName;
      audioConfig.denoise = { ...(audioConfig.denoise || {}), enable: false };

      const visionConfig = config.vision as any;
      const shouldEnableVision =
        mode === "multimodal" &&
        (Boolean(visionLlmNickName) || !hasExplicitRuntimeConfig(widgetConfig) || pipelineIncludes(visionSource.pipeline, "visionllm"));

      if (shouldEnableVision) {
        visionConfig.pipeline = normalizePipeline(visionSource.pipeline, ["visionllm", "tts"]);
        if (visionLlmNickName) visionConfig.llmNickName = visionLlmNickName;
        else delete visionConfig.llmNickName;
        if (!visionConfig.pipeline.includes("tts")) visionConfig.pipeline.push("tts");
        visionConfig.speechEngine = "realtime";
        visionConfig.realtimeLLM = true;
        visionConfig.realtimeAgent = true;
        visionConfig.realtimeSpeech = true;
        visionConfig.realtimeNickName = realtimeNickName;
        visionConfig.realtimeProvider = realtimeProvider;
        visionConfig.realtimeModel = realtimeModel;
        visionConfig.realtimeUrl = realtimeUrl;
        visionConfig.realtimeParams = { ...realtimeParams };
        if (visionTrigger) visionConfig.visionTrigger = visionTrigger;
        delete visionConfig.ttsNickName;
        delete visionConfig.ttsParams;
      } else {
        visionConfig.pipeline = [];
        delete visionConfig.llmNickName;
        delete visionConfig.ttsNickName;
        delete visionConfig.ttsParams;
      }
    }

    const systemPrompt = firstNonEmptyString(
      widgetRecord.systemPrompt,
      agentProfileSource.systemPrompt,
      audioSource.systemPrompt,
      visionSource.systemPrompt
    );
    const fallbackBehavior = firstNonEmptyString(
      widgetRecord.fallbackBehavior,
      agentProfileSource.fallbackBehavior,
      audioSource.fallbackBehavior,
      visionSource.fallbackBehavior
    );
    const fallbackText = firstNonEmptyString(
      widgetRecord.fallbackMessage,
      widgetRecord.fallbackResponse,
      agentProfileSource.fallbackMessage,
      agentProfileSource.fallbackResponse,
      audioSource.fallbackMessage,
      audioSource.fallbackResponse,
      visionSource.fallbackMessage,
      visionSource.fallbackResponse
    );

    if (systemPrompt) {
      (config.audio as any).systemPrompt = systemPrompt;
      (config.vision as any).systemPrompt = systemPrompt;
      config.audio = withRealtimeInstructions(config.audio, systemPrompt);
      config.vision = withRealtimeInstructions(config.vision, systemPrompt);
    }
    if (fallbackBehavior) {
      (config.audio as any).fallbackBehavior = fallbackBehavior;
      (config.vision as any).fallbackBehavior = fallbackBehavior;
    }
    if (fallbackText) {
      (config.audio as any).fallbackMessage = fallbackText;
      (config.audio as any).fallbackResponse = fallbackText;
      (config.vision as any).fallbackMessage = fallbackText;
      (config.vision as any).fallbackResponse = fallbackText;
    }
    if (widgetConfig?.extra && Array.isArray(widgetConfig.extra) && widgetConfig.extra.length > 0) {
      (config.audio as any).extra = widgetConfig.extra;
      (config.vision as any).extra = widgetConfig.extra;
    }

    if (hasKnowledgeBinding(widgetConfig)) {
      const knowledgeBase = widgetConfig?.knowledgeBase || {};
      const knowledgeResourceType = widgetConfig?.knowledgeResourceType || knowledgeBase.resourceType;
      const knowledgeResourceId = widgetConfig?.knowledgeResourceId || knowledgeBase.resourceId;
      const runtimeKnowledge = {
        ...knowledgeBase,
        enabled: knowledgeBase.enabled !== false,
        resourceType: knowledgeResourceType,
        resourceId: knowledgeResourceId,
        searchEndpoint: `${baseUrl.replace(/\/$/, "")}/v1/widget/knowledge-search`,
        sessionScoped: true,
        ...(sessionToken ? { sessionToken } : {}),
      };

      (config.audio as any).knowledgeResourceType = knowledgeResourceType;
      (config.audio as any).knowledgeResourceId = knowledgeResourceId;
      (config.audio as any).knowledgeBase = runtimeKnowledge;
      (config.vision as any).knowledgeResourceType = knowledgeResourceType;
      (config.vision as any).knowledgeResourceId = knowledgeResourceId;
      (config.vision as any).knowledgeBase = runtimeKnowledge;
    }

    // Sanitize empty values so Joi validation on the server receives only active fields.
    const stripEmpty = (obj: Record<string, any>) => {
      const cleaned: Record<string, any> = {};
      for (const [k, v] of Object.entries(obj)) {
        if (v !== "" && v !== null && v !== undefined) cleaned[k] = v;
      }
      return Object.keys(cleaned).length > 0 ? cleaned : undefined;
    };

    const sanitizeBlock = (block: Record<string, any>) => {
      const out = { ...block };
      for (const [key, value] of Object.entries(out)) {
        if (value === "" || value === null || value === undefined) delete out[key];
      }
      for (const key of ["ttsParams", "sttParams", "llmParams", "realtimeParams"] as const) {
        if (out[key] && typeof out[key] === "object") {
          const cleaned = stripEmpty(out[key]);
          if (cleaned) out[key] = cleaned;
          else delete out[key];
        }
      }
      return out;
    };

    const audioOut = preferWebRtcAgentOutput(sanitizeBlock(config.audio));
    const visionOut = sanitizeBlock(config.vision);
    if (mode === "multimodal" && Array.isArray(visionOut.pipeline) && visionOut.pipeline.length > 0) {
      return {
        audio: audioOut,
        vision: visionOut,
      };
    }
    return { audio: audioOut };
  };
  const confirmVoicePipelineReady = (attempt = 0) => {
    if (voicePipelineConfirmed.current || !socket.current || !agentRoom.current) {
      return;
    }

    socket.current.emit(
      "confirmVoicePipelineActive",
      { roomName: agentRoom.current, sessionId: socket.current.id },
      (ack?: { success?: boolean; retryable?: boolean }) => {
        if (ack?.success) {
          voicePipelineConfirmed.current = true;
          return;
        }

        if (ack?.retryable && attempt < 40) {
          const retryDelayMs = attempt < 8 ? 250 : 500;
          setTimeout(() => confirmVoicePipelineReady(attempt + 1), retryDelayMs);
          return;
        }

        if (attempt >= 40) {
          voicePipelineConfirmed.current = false;
          showToast("Media is still connecting. Try again in a moment.", "info");
        }
      }
    );
  };

  // ═══════════════════════════════════════════════════════════════
  // CAPTURE CONTROLS — preserved from AgentsMultimodal
  // ═══════════════════════════════════════════════════════════════

  const applyRealtimeCaptureConstraints = async () => {
    if (!realtimeVoiceMode.current || !doAEC.current) return;

    const current = sourceParameters.current;
    const params =
      typeof current.getUpdatedAllParams === "function"
        ? current.getUpdatedAllParams()
        : current;
    const streams = [
      params?.localStreamAudio,
      params?.localStream,
      params?.audioStream,
    ];
    const tracks = streams.flatMap((stream) =>
      typeof stream?.getAudioTracks === "function" ? stream.getAudioTracks() : []
    );

    await Promise.allSettled(
      [...new Set(tracks)].map((track: MediaStreamTrack) =>
        track.applyConstraints({
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        })
      )
    );
  };

  const startCapture = () => {
    if (!roomConnected.current) {
      showToast("Still connecting — just a moment.", "info");
      return;
    }

    const now = Date.now();
    if (now - lastCaptureToggleRef.current < 15000 && lastCaptureToggleRef.current > 0) {
      const timeLeft = Math.ceil(
        (15000 - (now - lastCaptureToggleRef.current)) / 1000
      );
      showToast(`Please wait ${timeLeft}s before toggling again.`, "info");
      return;
    }

    if (isCapturing) {
      stopCapture();
      return;
    }

    const runtimeConfig = buildRuntimeConfig();
    const audioRuntimeConfig: any = runtimeConfig?.audio || {};
    realtimeVoiceMode.current =
      String(audioRuntimeConfig.speechEngine || "").trim().toLowerCase() ===
        "realtime" ||
      (Array.isArray(audioRuntimeConfig.pipeline) &&
        audioRuntimeConfig.pipeline.includes("realtime"));
    void applyRealtimeCaptureConstraints();
    voicePipelineConfirmed.current = false;

    // One start at a time. Auto-start and a click (or a reconnect) used to
    // send two startDataBuffer calls; the second failed with "already
    // started" and its failure path removed the startBuffers listener the
    // first one was waiting on, so startBuffer was never sent and the agent
    // never heard the caller.
    if (captureStartInFlight.current) return;

    try {
      if (socket.current && agentRoom.current && socket.current?.id) {
        captureStartInFlight.current = true;
        let bufferRequested = false;
        // Never leave the control locked if the server goes quiet.
        setTimeout(() => {
          if (captureStartInFlight.current && !bufferRequested) {
            captureStartInFlight.current = false;
          }
        }, 10000);

        const beginAgentBuffer = () => {
          if (bufferRequested) return;
          bufferRequested = true;
          socket.current?.emit(
            "startBuffer",
            { roomName: agentRoom.current, member: "agent" },
            (response: any) => {
              captureStartInFlight.current = false;
              if (response?.success) {
                setIsCapturing(true);
                lastCaptureToggleRef.current = Date.now();
                setTimeout(() => setTick((t) => t + 1), 15500);
                confirmVoicePipelineReady();
                if (realtimeVoiceMode.current) scheduleReadyGreeting();
              } else {
                voicePipelineConfirmed.current = false;
                setIsCapturing(false);
                console.warn("[widget-agent] Failed to start buffer:", response?.reason);
                showToast(response?.reason || "Could not start media capture.", "error");
              }
            }
          );
        };

        socket.current.off("startBuffers");
        socket.current.once("startBuffers", beginAgentBuffer);

        socket.current.emit(
          "startDataBuffer",
          { roomName: agentRoom.current, config: runtimeConfig },
          (response: any) => {
            if (response?.success) {
              confirmVoicePipelineReady();
              return;
            }

            // The room's buffer is already running (a reconnect, or an
            // earlier start): that is a state to join, not an error. Keep
            // listening, and attach this caller directly if the server does
            // not announce startBuffers again.
            if (/already started/i.test(String(response?.reason || ""))) {
              setTimeout(() => {
                socket.current?.off("startBuffers", beginAgentBuffer);
                beginAgentBuffer();
              }, 1500);
              return;
            }

            captureStartInFlight.current = false;
            voicePipelineConfirmed.current = false;
            setIsCapturing(false);
            socket.current?.off("startBuffers", beginAgentBuffer);
            console.warn("[widget-agent] Failed to start data buffer:", response?.reason);
            showToast(response?.reason || "Could not prepare media capture.", "error");
          }
        );
      }
    } catch (error) {
      captureStartInFlight.current = false;
      console.error("Failed to start capture:", error);
    }
  };

  const clearReadyGreetingTimer = () => {
    if (readyGreetingTimer.current) {
      clearTimeout(readyGreetingTimer.current);
      readyGreetingTimer.current = null;
    }
  };

  const sendReadyGreeting = () => {
    if (readyGreetingSent.current || !socket.current || !agentRoom.current) return;
    const greeting = (
      connectGreeting ||
      `Hi, I'm ${agentName || "your MediaSFU assistant"}. I'm ready whenever you are.`
    ).slice(0, MAX_READY_GREETING_CHARS);
    readyGreetingSent.current = true;
    readyGreetingText.current = greeting;
    socket.current.emit("customAction", {
      id: `ready-${Date.now()}`,
      action: "speak",
      operation: "speak",
      mode: "speak",
      ttsOnly: true,
      message: { role: "assistant", content: greeting },
      returnTextOrAudio: "audio",
    });
  };

  const scheduleReadyGreeting = () => {
    if (readyGreetingSent.current) return;
    clearReadyGreetingTimer();
    readyGreetingTimer.current = setTimeout(() => {
      readyGreetingTimer.current = null;
      sendReadyGreeting();
    }, READY_GREETING_DELAY_MS);
  };

  const stopCapture = () => {
    if (!isCapturing) return;
    const now = Date.now();
    if (now - lastCaptureToggleRef.current < 15000 && lastCaptureToggleRef.current > 0) {
      const timeLeft = Math.ceil(
        (15000 - (now - lastCaptureToggleRef.current)) / 1000
      );
      showToast(`Please wait ${timeLeft}s before toggling again.`, "info");
      return;
    }

    if (socket.current) {
      socket.current.emit(
        "stopDataBuffer",
        { roomName: agentRoom.current },
        (response: any) => {
          if (response.success) {
            resetAudioPlayback();
            setIsCapturing(false);
            voicePipelineConfirmed.current = false;
            lastCaptureToggleRef.current = now;
            setTimeout(() => setTick((t) => t + 1), 15500);
          } else {
            console.warn("[widget-agent] Failed to stop data buffer:", response.reason);
          }
        }
      );
    }
  };

  // ═══════════════════════════════════════════════════════════════
  // SESSION MANAGEMENT
  // ═══════════════════════════════════════════════════════════════

  const startSession = async (selectedMode: StartMode) => {
    startModeRef.current = selectedMode;
    setPhase("connecting");
    await unlockAudioContext();
    setShowRoom(true);

    // Session time limit (15 minutes unless the face sets one)
    sessionTimeoutRef.current = setTimeout(() => {
      showToast("Session time limit reached.", "info");
      endSession();
    }, sessionLimitMs);
  };

  const endSession = useCallback(() => {
    webRtcOutputActive.current = false;
    if (readyGreetingTimer.current) {
      clearTimeout(readyGreetingTimer.current);
      readyGreetingTimer.current = null;
    }
    resetAudioPlayback({ restoreMic: false });
    setPhase("ended");
    if (isCapturing) {
      // Direct emit to stop capture
      if (socket.current) {
        socket.current.emit("stopDataBuffer", { roomName: agentRoom.current });
      }
      setIsCapturing(false);
      voicePipelineConfirmed.current = false;
    }
    // The page stays open after the session, so the camera and the microphone are turned off here.
    const { localStream, localStreamAudio, localStreamVideo } = sourceParameters.current;
    disconnectRoom({ sourceParameters: sourceParameters.current });
    for (const stream of [localStream, localStreamAudio, localStreamVideo]) stream?.getTracks?.().forEach((track: MediaStreamTrack) => track.stop());
    setShowRoom(false);
    if (sessionTimeoutRef.current) clearTimeout(sessionTimeoutRef.current);
    postToParent("agentDisconnect");
    onDisconnect?.();
  }, [isCapturing, onDisconnect]);

  // ═══════════════════════════════════════════════════════════════
  // TEXT INPUT — sends to pipeline via socket
  // ═══════════════════════════════════════════════════════════════

  /** `image: false` keeps the camera frame out of a vision-session message. */
  const sendTextMessage = async (override?: string, options: { image?: boolean } = {}) => {
    const text = (override ?? chatInput).trim();
    if (!text) return;

    pushMsg("You", text);
    setChatInput("");

    if (!isCapturing || !socket.current || !roomConnected.current) {
      pushMsg("System", canUseCamera ? "Start the mic or camera first to send messages." : "Still connecting. Try again in a moment.");
      return;
    }

    const messageContent = await buildKnowledgeAugmentedMessage(text);
    const runtimeConfig = buildRuntimeConfig();
    const audioRuntimeConfig: any = runtimeConfig?.audio || {};
    const realtimeMode =
      String(audioRuntimeConfig.speechEngine || "").trim().toLowerCase() === "realtime" ||
      (Array.isArray(audioRuntimeConfig.pipeline) && audioRuntimeConfig.pipeline.includes("realtime"));

    if (realtimeMode && !voicePipelineConfirmed.current) {


      confirmVoicePipelineReady();


      pushMsg("System", "Media is still connecting. Try again in a moment.");


      return;


    }



    // Route through the correct pipeline


    if (
      videoOn &&
      !disableVision.current &&
      config.vision.pipeline.length > 0
    ) {
      // Vision pipeline — customVisionAction
      socket.current.emit("customVisionAction", {
        id: `${Date.now()}`,
        message: { role: "user", content: messageContent },
        useImage: options.image !== false,
        forceImage: false,
        returnTextOrAudio: "all",
      });
    } else if (
      realtimeMode ||
      (
        Array.isArray(audioRuntimeConfig.pipeline) &&
        audioRuntimeConfig.pipeline.length > 0 &&
        audioRuntimeConfig.pipeline.some((p: string) => p === "ttllm")
      )
    ) {
      // Audio LLM pipeline — customAction
      socket.current.emit("customAction", {
        id: `${Date.now()}`,
        message: { role: "user", content: messageContent },
        returnTextOrAudio: "all",
      });
    } else {
      pushMsg("System", "No LLM pipeline active to handle text.");
    }
  };

  // ═══════════════════════════════════════════════════════════════
  // MEDIA CONTROLS
  // ═══════════════════════════════════════════════════════════════

  const toggleMicHandler = async () => {
    if (!audioUnlocked.current) await unlockAudioContext();
    if (Object.keys(sourceParameters.current).length === 0) {
      showToast("Please connect first.", "info");
      return;
    }
    await toggleAudio({ sourceParameters: sourceParameters.current });
  };

  const toggleCameraHandler = async () => {
    if (!audioUnlocked.current) await unlockAudioContext();
    // Reset disableVision so user can start a new burst
    if (disableVision.current && !videoOn) {
      disableVision.current = false;
      sessionVisionTime.current = 0;
    }
    if (Object.keys(sourceParameters.current).length === 0) {
      showToast("Please connect first.", "info");
      return;
    }
    await toggleVideo({ sourceParameters: sourceParameters.current });
  };

  /* Move to the other camera. The visitor always ends on a working camera: with one camera the SDK is never called
     (its switch turns the camera off first and nothing turns it back on when the new camera fails); a failed switch
     re-publishes the previous camera, then the default one. Desktops move by deviceId; phones flip front/back first.
     silent: no toast (automatic flips). See cameraSwitch.ts. */
  const swapCamera = async (options: { silent?: boolean } = {}): Promise<CameraSwitchResult> => {
    const params = sourceParameters.current;
    const outcome: CameraSwitchResult = Object.keys(params).length === 0
      ? { ok: false, reason: "not-connected" }
      : await switchToNextCamera({ listCameras: listVideoInputs, isPhone: isPhoneLike(), camera: cameraOps({ sourceParameters: params }) });
    if (!outcome.ok && !options.silent) showToast(cameraSwitchMessage(outcome), "info");
    return outcome;
  };

  /* Publish a chosen camera (picker). Picking the camera in use does nothing; a camera that cannot open leaves the
     current one on. */
  const chooseCamera = async (deviceId: string): Promise<CameraSwitchResult> => {
    const params = sourceParameters.current;
    if (!deviceId || Object.keys(params).length === 0) return { ok: false, reason: "not-connected" };
    const outcome = await pickCamera(cameraOps({ sourceParameters: params }), deviceId);
    if (!outcome.ok) showToast(cameraSwitchMessage(outcome), "info");
    return outcome;
  };

  const chooseMicrophone = async (deviceId: string) => {
    if (!deviceId || Object.keys(sourceParameters.current).length === 0) return;
    await selectMicrophone({ sourceParameters: sourceParameters.current, deviceId });
  };

  const toggleAECHandler = () => {
    doAEC.current = !doAEC.current;
    if (doAEC.current && realtimeVoiceMode.current) {
      void applyRealtimeCaptureConstraints();
    }
    showToast(
      `Echo cancellation ${doAEC.current ? "on" : "off"}`,
      "info"
    );
    // Force re-render for UI update
    setSourceChanged((prev) => prev + 1);
  };

  // ═══════════════════════════════════════════════════════════════
  // VISION TIME MANAGEMENT — preserved exactly
  // ═══════════════════════════════════════════════════════════════

  const manageVisionTime = () => {
    if ((!videoOn || !isCapturing) && sessionTimerRef.current) {
      clearInterval(sessionTimerRef.current);
    }
    if (disableVision.current) return;
    if (sessionTimerRef.current) return;

    if (visionTimeLimitTotal > 0 && totalVisionTime.current >= visionTimeLimitTotal) {
      if (!disableVision.current) {
        showToast("Vision disabled. Maximum time reached.", "info");
        if (Object.keys(sourceParameters.current).length !== 0) {
          toggleVideo({ sourceParameters: sourceParameters.current });
        }
        disableVision.current = true;
        return;
      }
    }

    sessionVisionTime.current = 0;
    sessionTimerRef.current = setInterval(() => {
      if (!videoOn || !isCapturing) {
        clearInterval(sessionTimerRef.current!);
        sessionTimerRef.current = null;
        return;
      }
      sessionVisionTime.current += 1000;
      totalVisionTime.current += 1000;

      if (visionTimeLimitPerCapture > 0 && sessionVisionTime.current >= visionTimeLimitPerCapture) {
        // Burst complete — turn camera off; user can toggle back on for next burst
        if (Object.keys(sourceParameters.current).length !== 0) {
          toggleVideo({ sourceParameters: sourceParameters.current });
        }
        disableVision.current = true;
        clearInterval(sessionTimerRef.current!);
        sessionTimerRef.current = null;
        showToast("Camera paused after vision burst. Tap camera to start a new burst.", "info");
      }
      if (visionTimeLimitTotal > 0 && totalVisionTime.current >= visionTimeLimitTotal) {
        if (Object.keys(sourceParameters.current).length !== 0) {
          toggleVideo({ sourceParameters: sourceParameters.current });
        }
        disableVision.current = true;
        clearInterval(sessionTimerRef.current!);
        sessionTimerRef.current = null;
        showToast("Vision disabled. Maximum camera time reached.", "info");
      }
    }, 1000);
  };

  // ═══════════════════════════════════════════════════════════════
  // SOURCE PARAMETER WIRING + SOCKET SETUP
  // (The critical effect — preserved from AgentsMultimodal)
  // ═══════════════════════════════════════════════════════════════

  useEffect(() => {
    if (Object.keys(sourceParameters.current).length === 0) return;

    // Sync mic state
    if (sourceParameters.current.audioAlreadyOn !== micOn.current) {
      micOn.current = sourceParameters.current.audioAlreadyOn;
    }
    // Sync video state
    if (sourceParameters.current.videoAlreadyOn !== videoOn) {
      setVideoOn(sourceParameters.current.videoAlreadyOn);
    }
    // This widget is cloud-only. Buffer and agent events belong to the
    // primary MediaSFU room socket; localSocket is the community/cloud bridge.
    if (sourceParameters.current.socket?.id && !socket.current) {
      socket.current = sourceParameters.current.socket;
    }
    // Audio level
    if (sourceParameters.current.audioLevel !== audioLevel.current) {
      audioLevel.current = sourceParameters.current.audioLevel;
    }
    // Video stream → selfVideoRef
    if (sourceParameters.current.localStreamVideo && selfVideoRef.current) {
      if (
        selfVideoRef.current.srcObject !==
        sourceParameters.current.localStreamVideo
      ) {
        selfVideoRef.current.srcObject =
          sourceParameters.current.localStreamVideo;
      }
    }

    // ── Room connected — wire socket listeners + auto-capture ──
    if (sourceParameters.current.socket?.id && !roomConnected.current) {
      roomConnected.current = true;
      setPhase("active");

      const typeHint = canType ? " or type below" : "";
      const modeLabel =
        startModeRef.current === "vision" && canUseCamera
          ? `Show something on camera${typeHint}.`
          : startModeRef.current === "both" && canUseCamera
          ? `Speak, show something${canType ? ", or type below" : ""}.`
          : `Start speaking${typeHint}.`;
      setChatMessages([
        {
          sender: "Agent",
          message:
            connectGreeting ||
            `Hello! I'm ${agentName || "your AI assistant"}. ${modeLabel}`,
          timestamp: Date.now(),
        },
      ]);
      console.log("[widget-agent] Connected to room");

      if (sourceParameters.current.roomName !== agentRoom.current) {
        agentRoom.current = sourceParameters.current.roomName;
      }

      try {
        if (!socket.current) return;

        socketListenerCleanup.current?.();
        const boundSocket = socket.current;
        const listeners: Array<[string, (...args: any[]) => void]> = [
          ["webAgentOutputModeV1", (data: unknown) => {
            const active = isWebRtcAgentOutputActive(data as any);
            webRtcOutputActive.current = active;
            if (active) resetAudioPlayback({ restoreMic: false });
          }],
          ["pipelineAudioChunk", (data: any) => {
            handleSocketAudioPayload(data);
          }],
          ["pipelineAudioStreamComplete", (data: any) => {
            const streamKey = realtimeAudioKey(data);
            flushPcmJitterBuffer(streamKey || undefined);
            resetPcmJitterBuffer();
            realtimeAudioAccumulator.current = {
              key: "",
              bytes: null,
              updatedAt: 0,
            };
            clearStreamedAudioPending();
            streamingPlaybackComplete.current = true;
            void finishAgentPlaybackIfIdle();
          }],
          ["pipelineResult", (data: any) => {
            handlePipelineTextPayload(data);
            handleSocketAudioPayload(data, { suppressIfStreaming: true });
          }],
          ["pipelineResultVision", (data: any) => {
            handlePipelineTextPayload(data, { vision: true });
            // Vision audio is only emitted with the final result; it has no
            // preceding pipelineAudioChunk to deduplicate.
            handleSocketAudioPayload(data);
          }],
          ["customResult", (data: any) => {
            handlePipelineTextPayload(data);
            handleSocketAudioPayload(data, { suppressIfStreaming: true });
          }],
          ["customResultVision", (data: any) => {
            handlePipelineTextPayload(data, { vision: true });
            // Custom vision audio is also final-only, so it should not be
            // suppressed by recent realtime audio chunks from the mic path.
            handleSocketAudioPayload(data);
          }],
          ["pipelineError", (data: any) => {
            console.warn("[widget-agent] pipelineError:", data?.error || data);
          }],
          ["pipelineErrorVision", (data: any) => {
            console.warn("[widget-agent] pipelineErrorVision:", data?.error || data);
          }],
          ["customError", (data: any) => {
            console.warn("[widget-agent] customError:", data?.error || data);
          }],
          ["customErrorVision", (data: any) => {
            console.warn("[widget-agent] customErrorVision:", data?.error || data);
          }],
          ["disconnect", () => {
            webRtcOutputActive.current = false;
            resetAudioPlayback({ restoreMic: false });
            roomConnected.current = false;
            autoCaptureTriggered.current = false;
            pushMsg("System", "Session ended.");
            console.warn("[widget-agent] Socket disconnected");
            postToParent("agentDisconnect");
            onDisconnect?.();
          }],
        ];

        listeners.forEach(([event, handler]) => {
          boundSocket.on(event, handler);
        });
        const cleanup = () => {
          listeners.forEach(([event, handler]) => {
            boundSocket.off(event, handler);
          });
          if (socketListenerCleanup.current === cleanup) {
            socketListenerCleanup.current = null;
          }
        };
        socketListenerCleanup.current = cleanup;
      } catch (error) {
        console.error("Failed to set up socket listeners:", error);
      }

      // ── Auto-capture: enable media based on startMode ──
      if (!autoCaptureTriggered.current) {
        autoCaptureTriggered.current = true;
        setTimeout(async () => {
          try {
            // Unlock audio context for playback
            if (!audioContextRef.current)
              audioContextRef.current = new AudioContext();
            if (audioContextRef.current.state === "suspended") {
              await audioContextRef.current.resume();
              audioUnlocked.current = true;
            }

            // The SDK creates its mediasoup device after the socket connects. Turning the mic
            // on before the device exists makes createSendTransport return without a transport
            // while transportCreated is still set: the agent greets but never hears the
            // visitor, and later toggles can't recover.
            const deviceBy = Date.now() + 10000;
            let refreshAt = 0;
            while (!sourceParameters.current.device && Date.now() < deviceBy && roomConnected.current) {
              if (Date.now() >= refreshAt) {
                refreshAt = Date.now() + 1000;
                try {
                  sourceParameters.current.getUpdatedAllParams?.();
                } catch {
                  /* snapshot refresh only */
                }
              }
              await new Promise((resolve) => setTimeout(resolve, 150));
            }

            // Turn on mic if user chose voice or both
            if (
              (startModeRef.current === "voice" ||
                startModeRef.current === "both") &&
              !micOn.current
            ) {
              await toggleAudio({
                sourceParameters: sourceParameters.current,
              });
            }

            // Turn on camera if user chose vision or both
            if (
              (startModeRef.current === "vision" ||
                startModeRef.current === "both") &&
              !sourceParameters.current.videoAlreadyOn
            ) {
              await toggleVideo({
                sourceParameters: sourceParameters.current,
              });
            }

            // Start capture once the media the agent needs is actually live,
            // not after a fixed delay. With mic permission already granted,
            // toggleAudio returns before the producer exists, so a fixed timer
            // raced it; with a permission prompt the user's click hid the race.
            const wantsMic =
              startModeRef.current === "voice" || startModeRef.current === "both";
            const wantsCamera =
              startModeRef.current === "vision" || startModeRef.current === "both";
            const mediaLive = () =>
              (!wantsMic || Boolean(sourceParameters.current.audioAlreadyOn)) &&
              (!wantsCamera || Boolean(sourceParameters.current.videoAlreadyOn));
            const readyBy = Date.now() + 8000;
            while (!mediaLive() && Date.now() < readyBy && roomConnected.current) {
              await new Promise((resolve) => setTimeout(resolve, 150));
            }
            // A short settle so the producer is registered server-side.
            await new Promise((resolve) => setTimeout(resolve, 400));
            if (roomConnected.current && !isCapturingRef.current) {
              startCapture();
            }
          } catch (e) {
            console.error("Auto-capture setup failed:", e);
          }
        }, 800);
      }
    }

    // Alert messages from SDK
    if (
      sourceParameters.current.alertMessage &&
      sourceParameters.current.alertMessage !== ""
    ) {
      showToast(sourceParameters.current.alertMessage, "info");
      if (
        sourceParameters.current.alertMessage.includes(
          "You have been disconnected"
        )
      ) {
        postToParent("agentDisconnect");
        onDisconnect?.();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceChanged]);

  // ── Vision time tracking ──
  useEffect(() => {
    if (videoOn && isCapturing) {
      manageVisionTime();
    } else {
      if (sessionTimerRef.current) {
        clearInterval(sessionTimerRef.current);
        sessionTimerRef.current = null;
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoOn, isCapturing]);

  // ── Cleanup socket listeners ──
  useEffect(() => {
    return () => {
      try {
        socketListenerCleanup.current?.();
        socket.current?.off("startBuffers");
      } catch {
        /* ignore */
      }
    };
  }, []);

  // ── Cleanup room on unmount ──
  useEffect(() => {
    return () => {
      resetAudioPlayback({ restoreMic: false });
      if (roomConnected.current) {
        disconnectRoom({ sourceParameters: sourceParameters.current });
      }
      if (sessionTimeoutRef.current) clearTimeout(sessionTimeoutRef.current);
      if (sessionTimerRef.current) clearInterval(sessionTimerRef.current);
      if (visionCaptionTimer.current)
        clearTimeout(visionCaptionTimer.current);
      if (streamedAudioResetTimer.current)
        clearTimeout(streamedAudioResetTimer.current);
    };
  }, []);

  // ── Auto-scroll chat ──
  useEffect(() => {
    if (chatBoxRef.current)
      chatBoxRef.current.scrollTop = chatBoxRef.current.scrollHeight;
  }, [chatMessages]);

  // ── Periodic mic reminder ──
  useEffect(() => {
    const interval = setInterval(() => {
      if (
        !micOn.current &&
        !videoOn &&
        isCapturing &&
        Date.now() - lastMicAlert.current > 30000
      ) {
        showToast(canUseCamera ? "Tap the mic or camera to talk" : "Tap the mic to talk", "info");
        lastMicAlert.current = Date.now();
      } else {
        lastMicAlert.current = Date.now();
      }
    }, 10000);
    return () => clearInterval(interval);
  }, [isCapturing, videoOn, showToast]);

  // ── Dark mode body class ──
  useEffect(() => {
    document.body.classList.toggle("dark", isDarkMode);
  }, [isDarkMode]);

  // ── Tick interval — update timestamps & cooldown state ──
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 15000);
    return () => clearInterval(id);
  }, []);

  // ═══════════════════════════════════════════════════════════════
  // ORB STATE
  // ═══════════════════════════════════════════════════════════════

  const orbState = (() => {
    if (!roomConnected.current || !isCapturing) return "inactive";
    if (animate) return "speaking";
    if (micOn.current) return "listening";
    return "idle";
  })();

  const orbLabel = (() => {
    if (phase === "connecting") return "Connecting\u2026";
    if (!roomConnected.current) return "Connecting\u2026";
    if (!isCapturing) {
      return lastCaptureToggleRef.current > 0 ? "Session paused" : "Starting\u2026";
    }
    if (animate) return "Speaking\u2026";
    if (micOn.current) return "Listening\u2026";
    return "Ready when you are";
  })();

  /** Current agent voice level, 0..1 (read on animation frames). */
  const readAgentLevel = useCallback((): number => {
    const analyser = outputAnalyser.current;
    if (!analyser) return 0;
    const data = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(data);
    let peak = 0;
    for (const sample of data) {
      const v = Math.abs(sample - 128) / 128;
      if (v > peak) peak = v;
    }
    return Math.min(1, peak * 1.6);
  }, []);

  /** Current microphone level, 0..1 (from the SDK's level meter). */
  const readMicLevel = useCallback((): number => {
    const raw = Number(sourceParameters.current?.audioLevel) || 0;
    // The SDK reports roughly 0..127.
    return Math.max(0, Math.min(1, raw / 60));
  }, []);

  const room = showRoom ? (
    <MediaSFUHandler
      action={showRoomDetails.current.action}
      duration={showRoomDetails.current.duration}
      capacity={showRoomDetails.current.capacity}
      name={showRoomDetails.current.name}
      meetingID={showRoomDetails.current.meetingID}
      sourceParameters={sourceParameters.current}
      updateSourceParameters={updateSourceParameters}
      apiBaseUrl={baseUrl}
      credentials={credentials}
      roomPath={roomPath}
      onRoomError={onRoomError}
    />
  ) : null;

  return {
    /** Mount this (it renders nothing visible); it owns the room. */
    room,
    phase,
    orbState,
    orbLabel,
    isCapturing,
    micOn: micOn.current,
    cameraOn: videoOn,
    agentSpeaking: animate,
    messages: chatMessages,
    toast,
    visionCaption,
    selfVideoRef,
    start: startSession,
    end: endSession,
    toggleMic: toggleMicHandler,
    toggleCamera: toggleCameraHandler,
    /** Front/back flip on phones (SDK switchVideoAlt). */
    swapCamera,
    /** Publish a specific camera or microphone (deviceId from enumerateDevices) without leaving the room. */
    chooseCamera,
    chooseMicrophone,
    /** The camera and mic tracks the room is publishing, for local stills,
     *  torch/zoom constraints and evidence recordings. */
    getLocalVideoTrack: (): MediaStreamTrack | null =>
      sourceParameters.current.localStreamVideo?.getVideoTracks?.()[0] || null,
    getLocalAudioTrack: (): MediaStreamTrack | null =>
      sourceParameters.current.localStream?.getAudioTracks?.()[0] || null,
    sendText: sendTextMessage,
    readAgentLevel,
    readMicLevel,
  };
}

export type AgentSession = ReturnType<typeof useAgentSession>;

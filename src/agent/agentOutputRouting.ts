export type AgentOutputModeNotice = {
  mode?: unknown;
  state?: unknown;
};

/**
 * Widgets always prefer the room's WebRTC audio track over socket audio and
 * include agent output in room recordings unless the caller explicitly opts
 * out.
 */
export function preferWebRtcAgentOutput<T extends Record<string, unknown>>(
  audio: T
): T & { preferWebRTCOutput: true; recordAgentOutput: boolean } {
  return {
    ...audio,
    preferWebRTCOutput: true,
    recordAgentOutput: audio.recordAgentOutput !== false,
  };
}

export function isWebRtcAgentOutputActive(
  notice: AgentOutputModeNotice | null | undefined
): boolean {
  return notice?.mode === "webrtc" && notice?.state === "active";
}

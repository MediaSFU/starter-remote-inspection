// Nicknames are public identifiers; provider/account keys belong on the server.
export const AGENT_API_BASE = window.location.origin;
export const AGENT_PIPELINE_CONFIG = Object.freeze({
  speechEngine: 'realtime',
  realtimeNickName: process.env.INSPECTION_REALTIME_NICKNAME || '',
  // Empty: the model saved with that credential.
  realtimeModel: process.env.INSPECTION_REALTIME_MODEL || '',
  llmNickName: process.env.INSPECTION_LLM_NICKNAME || '',
  textLlmNickName: process.env.INSPECTION_LLM_NICKNAME || '',
  visionLlmNickName: process.env.INSPECTION_VISION_NICKNAME || '',
  sttNickName: process.env.INSPECTION_STT_NICKNAME || '',
  ttsNickName: process.env.INSPECTION_TTS_NICKNAME || '',
});

/**
 * Realtime (speech-to-speech) sessions take their instructions from
 * realtimeParams.instructions only. The media server ranks realtime params,
 * which include the credential's own extras, above the block's systemPrompt,
 * so a default `instructions` on that credential wins and the page's prompt
 * is never seen. Mirroring the prompt into realtimeParams puts it in front.
 * A page that sets realtimeParams.instructions itself keeps its own.
 */
export function withRealtimeInstructions<T extends Record<string, any>>(
  block: T,
  systemPrompt: string
): T {
  const prompt = typeof systemPrompt === "string" ? systemPrompt.trim() : "";
  if (!prompt || block?.speechEngine !== "realtime") return block;
  const params =
    block.realtimeParams && typeof block.realtimeParams === "object" && !Array.isArray(block.realtimeParams)
      ? block.realtimeParams
      : {};
  const own = params.instructions;
  if (typeof own === "string" && own.trim()) return block;
  return { ...block, realtimeParams: { ...params, instructions: prompt } };
}

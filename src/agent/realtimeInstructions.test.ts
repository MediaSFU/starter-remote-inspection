/**
 * @jest-environment node
 */
import { withRealtimeInstructions } from "./realtimeInstructions.ts";

// The realtime audio block as buildRuntimeConfig emits it for the faces.
const realtimeAudio = (): Record<string, any> => ({
  speechEngine: "realtime",
  pipeline: ["realtime", "return"],
  realtimeLLM: true,
  realtimeAgent: true,
  realtimeSpeech: true,
  realtimeNickName: "geminiRealtimeDemo",
  llmNickName: "geminiRealtimeDemo",
  realtimeParams: { voice: "Puck" },
  systemPrompt: "You are Robo.",
});

describe("withRealtimeInstructions", () => {
  it("mirrors the prompt into realtimeParams.instructions for a realtime block", () => {
    const block = realtimeAudio();
    const out = withRealtimeInstructions(block, "You are Robo.");
    expect(out.realtimeParams).toEqual({ voice: "Puck", instructions: "You are Robo." });
    expect(out.systemPrompt).toBe("You are Robo.");
    expect(out.pipeline).toEqual(["realtime", "return"]);
    // The input block is not mutated.
    expect(block.realtimeParams).toEqual({ voice: "Puck" });
  });

  it("creates realtimeParams when the block has none", () => {
    const { realtimeParams, ...block } = realtimeAudio();
    expect(withRealtimeInstructions(block, "Only the prompt.").realtimeParams).toEqual({
      instructions: "Only the prompt.",
    });
  });

  it("keeps instructions a page sets itself (the agency try call)", () => {
    const block = { ...realtimeAudio(), realtimeParams: { instructions: "Agency script." } };
    expect(withRealtimeInstructions(block, "Generic prompt.")).toBe(block);
  });

  it("treats blank instructions as unset", () => {
    const block = { ...realtimeAudio(), realtimeParams: { instructions: "  " } };
    expect(withRealtimeInstructions(block, "Prompt.").realtimeParams.instructions).toBe("Prompt.");
  });

  it("leaves a classic (stitched) block alone", () => {
    const block = { pipeline: ["stt", "ttllm", "tts"], llmNickName: "demoOpenAILLM", systemPrompt: "x" };
    expect(withRealtimeInstructions(block, "x")).toBe(block);
  });

  it("leaves the block alone without a prompt", () => {
    const block = realtimeAudio();
    expect(withRealtimeInstructions(block, "")).toBe(block);
    expect(withRealtimeInstructions(block, "   ")).toBe(block);
  });

  it("gives a realtime vision block its own copy", () => {
    const shared = { voice: "Puck" };
    const audio = withRealtimeInstructions({ ...realtimeAudio(), realtimeParams: shared }, "P");
    const vision = withRealtimeInstructions(
      { pipeline: ["visionllm", "tts"], speechEngine: "realtime", realtimeParams: { ...shared } },
      "P"
    );
    expect(vision.realtimeParams).toEqual({ voice: "Puck", instructions: "P" });
    expect(vision.realtimeParams).not.toBe(audio.realtimeParams);
    expect(shared).toEqual({ voice: "Puck" });
  });

  it("trims the prompt", () => {
    expect(withRealtimeInstructions(realtimeAudio(), "  Hi.  ").realtimeParams.instructions).toBe("Hi.");
  });
});

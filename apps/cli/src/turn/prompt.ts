import { MAX_TURN_INPUT_BYTES } from "@maiaos/sdk";

import { readBoundedStdin } from "../command-line/stdin.js";

const MAX_TURN_INPUT_CHUNKS = 1024;

export const readTurnPrompt = async (
  input: AsyncIterable<string | Uint8Array>,
): Promise<string> =>
  readBoundedStdin(input, {
    label: "turn prompt",
    maxBytes: MAX_TURN_INPUT_BYTES,
    maxChunks: MAX_TURN_INPUT_CHUNKS,
  });

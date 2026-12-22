import { Buffer } from "node:buffer";

import type { Terminal } from "@maiaos/protocol";
import { Effect } from "effect";

import type { makeSessionTestDatabase } from "../../../testing/database.js";
import { seedRunningLiveTerminal } from "../../../testing/live-terminal.js";
import { showTerminal } from "../../storage/index.js";
import type {
  LiveTerminalOutputPolicy,
  LiveTerminalOutputService,
} from "../output.js";

export const liveTerminal = (
  database: ReturnType<typeof makeSessionTestDatabase>,
  terminalId: string,
): Terminal => {
  seedRunningLiveTerminal(database, terminalId);
  return showTerminal(database, terminalId).terminal;
};

export const append = (
  output: LiveTerminalOutputService,
  terminalId: string,
  text: string,
) =>
  output.append({
    bytes: Buffer.from(text, "utf8"),
    generation: 1,
    terminalId,
  });

export const readAfter = (
  output: LiveTerminalOutputService,
  terminal: Terminal,
  input: { readonly after: string; readonly limit?: number },
) =>
  output.read(terminal, {
    afterChunkCursor: input.after,
    limit: input.limit ?? 8,
    terminalId: terminal.id,
  });

/** A page as cursors and text, with the gap's oldest available cursor when lost. */
export const page = (
  output: LiveTerminalOutputService,
  terminal: Terminal,
  input: { readonly after: string; readonly limit?: number },
) =>
  readAfter(output, terminal, input).pipe(
    Effect.map((result) => ({
      gap: result.gap?.oldestAvailableCursor,
      head: result.headChunkCursor,
      items: result.items.map((chunk) => ({
        cursor: chunk.cursor,
        text:
          "bytesBase64" in chunk
            ? Buffer.from(chunk.bytesBase64, "base64").toString("utf8")
            : "",
      })),
      next: result.nextChunkCursor,
    })),
  );

export const smallPolicy: LiveTerminalOutputPolicy = {
  generationCursors: 100n,
  globalBytes: 100,
  globalChunks: 100,
  terminalBytes: 100,
  terminalChunks: 100,
  terminalLines: 100,
};

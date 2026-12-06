/**
 * TEST INFRASTRUCTURE. The SYNC-HIDDEN harness's side of the Desktop timing
 * probe's socket: one command line out, one JSON answer line back, and the
 * narrowing of what the probe and the pages answer.
 */
import { createConnection } from "node:net";

/** An answer's fields; none for an answer that holds no object. */
export const recordOf = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null
    ? Object.fromEntries(Object.entries(value))
    : {};

/** A page's stamps: each watched text and the epoch milliseconds it showed. */
export const stampsOf = (value: unknown): Record<string, number> =>
  Object.fromEntries(
    Object.entries(recordOf(value)).filter(
      (entry): entry is [string, number] => typeof entry[1] === "number",
    ),
  );

/** How long a command waits for its answer: past the probe's own 15 s read deadline. */
const ANSWER_DEADLINE_MS = 20_000;

/** One command to the probe and its one answer line; a probe that goes silent or closes fails it. */
const answerLine = (socket: string, line: string) =>
  new Promise<string>((resolve, reject) => {
    const connection = createConnection(socket);
    const chunks: Buffer[] = [];
    connection.setTimeout(ANSWER_DEADLINE_MS, () => {
      connection.destroy(new Error("Desktop probe: no answer in time"));
    });
    connection.on("close", () => {
      reject(new Error("Desktop probe: closed before it answered"));
    });
    connection.on("data", (chunk) => {
      chunks.push(chunk);
      const text = Buffer.concat(chunks).toString();
      if (text.includes("\n")) {
        connection.end();
        resolve(text.trim());
      }
    });
    connection.on("error", reject);
    connection.write(`${line}\n`);
  });

/**
 * Sends `line` to the probe at `socket` and parses its answer. An answer
 * that names an error (`no_answer` when the page's main thread did not run
 * the read within the probe's deadline) fails.
 */
export const askProbe = async (
  socket: string,
  line: string,
): Promise<unknown> => {
  const parsed: unknown = JSON.parse(await answerLine(socket, line));
  const { error } = recordOf(parsed);
  if (typeof error === "string") throw new Error(`Desktop probe: ${error}`);
  return parsed;
};

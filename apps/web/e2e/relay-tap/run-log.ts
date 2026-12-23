/**
 * TEST INFRASTRUCTURE. The run's own record beside the runner's output: the
 * Node's output, the sign-in refusals and the upgrades the Node refused, so a
 * failing run names its cause. The global setup clears the folder at the
 * start of each run, so it holds one run's record. It holds no code, ticket
 * or token: every line goes through `redacted` first.
 */
import { appendFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";

export const RUN_LOG_DIRECTORY = fileURLToPath(
  new URL("../../../../.artifacts/playwright/web-logs", import.meta.url),
);

/**
 * Drops a ticket or a sign-in code from a line before the record takes it:
 * the URL forms (`ticket=`, `#code=`) and the JSON fields (`"ticket"`,
 * `"code"`). A `"code"` that is a snake_case error code stays, so a refusal
 * still names its cause; a sign-in code is random base64url.
 */
export const redacted = (line: string) =>
  line
    .replaceAll(/ticket=[\w-]+/gu, "ticket=<redacted>")
    .replaceAll(/#code=[\w-]+/gu, "#code=<redacted>")
    .replaceAll(/"ticket"\s*:\s*"[^"]*"/gu, '"ticket":"<redacted>"')
    .replaceAll(
      /"code"\s*:\s*"(?![a-z]+(?:_[a-z]+)*")[^"]*"/gu,
      '"code":"<redacted>"',
    );

/**
 * Cuts a stream's chunks into whole lines for `write`, so a value that a
 * chunk boundary splits reaches the redaction whole. `end` passes on the
 * last line when it has no line break.
 */
export const lineSplitter = (write: (line: string) => void) => {
  const decoder = new StringDecoder("utf8");
  let carried = "";
  return {
    end: () => {
      const rest = carried + decoder.end();
      carried = "";
      if (rest !== "") write(rest);
    },
    push: (chunk: Buffer) => {
      const lines = (carried + decoder.write(chunk)).split(/\r?\n/u);
      carried = lines.pop() ?? "";
      lines.forEach(write);
    },
  };
};

/** Removes the previous run's record. */
export const clearRunLog = () => {
  rmSync(RUN_LOG_DIRECTORY, { force: true, recursive: true });
};

/** Appends one stamped line to the named record. */
export const appendRunLog = (name: string, line: string) => {
  mkdirSync(RUN_LOG_DIRECTORY, { recursive: true });
  appendFileSync(
    join(RUN_LOG_DIRECTORY, name),
    `${new Date().toISOString()} ${redacted(line)}\n`,
  );
};

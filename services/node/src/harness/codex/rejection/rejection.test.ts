import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { Effect, Logger, References } from "effect";
import { describe, expect, it } from "vitest";

import {
  boundedVendorText,
  codexRejection,
  codexRejectionCode,
} from "./rejection.js";

const CODEX_DIRECTORY = fileURLToPath(new URL("..", import.meta.url));
const PROTOCOL_ERROR_CODE = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u;

/** Each method Maia sends to Codex, and the failure code its rejection stores. */
const METHOD_CODES = new Map([
  ["account/rateLimits/read", "codex_account_rate_limits_read_rejected"],
  ["account/read", "codex_account_read_rejected"],
  ["initialize", "codex_initialize_rejected"],
  ["mcpServerStatus/list", "codex_mcp_server_status_list_rejected"],
  ["thread/resume", "codex_thread_resume_rejected"],
  ["thread/start", "codex_thread_start_rejected"],
  ["turn/interrupt", "codex_turn_interrupt_rejected"],
  ["turn/start", "codex_turn_start_rejected"],
]);

describe("the failure code of a rejected method", () => {
  it("names every method the Codex harness sends", async () => {
    const sources = await Promise.all(
      ["read-channel.ts", "session.ts", "session-mcp.ts"].map((file) =>
        readFile(`${CODEX_DIRECTORY}${file}`, "utf8"),
      ),
    );
    const sent = sources.flatMap((source) =>
      [...source.matchAll(/method: "([^"]+)"/gu)].map((match) => match[1]),
    );
    expect(sent.length).toBeGreaterThan(5);
    sent.forEach((method) => {
      expect(METHOD_CODES.has(method ?? "")).toBe(true);
    });
  });

  it("is a valid protocol error code, split at camelCase boundaries", () => {
    METHOD_CODES.forEach((code, method) => {
      expect(codexRejectionCode(method)).toBe(code);
      expect(code).toMatch(PROTOCOL_ERROR_CODE);
      expect(code.length).toBeLessThanOrEqual(64);
    });
  });

  it("stays valid for an odd or empty method", () => {
    expect(codexRejectionCode("")).toBe("codex_request_rejected");
    expect(codexRejectionCode("//")).toBe("codex_request_rejected");
    expect(codexRejectionCode("A/B c")).toBe("codex_a_b_c_rejected");
    const long = codexRejectionCode(`${"abc/".repeat(40)}end`);
    expect(long).toMatch(PROTOCOL_ERROR_CODE);
    expect(long.length).toBeLessThanOrEqual(64);
  });
});

describe("vendor text for the Node log", () => {
  it("keeps a readable sentence and its paths", () => {
    expect(
      boundedVendorText(
        "execvp of /opt/codex/bin/codex failed: No such file or directory",
      ),
    ).toBe("execvp of /opt/codex/bin/codex failed: No such file or directory");
  });

  it("drops control characters and color codes, and makes line breaks one space", () => {
    expect(
      boundedVendorText("a\u0000b\r\nc\u001B[31md\u001B[0m‮e\u0085f\t g"),
    ).toBe("ab cdef g");
  });

  it("replaces secret-looking text of each shape", () => {
    const secrets = [
      "Authorization: Bearer abc.def.ghi",
      "Bearer abcdefgh",
      "api_key=sk-live-1234",
      "OPENAI_API_KEY: hunter2",
      "password=hunter2",
      'password: "hunter 2"',
      "'token' = 'two words'",
      '"api_key": "two words"',
      "password hunter2",
      "invalid token hunter2",
      "sk-test-1234",
      "sk_live_1234",
      "https://user:pass@",
      "https://tokenonly@",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln",
      "c".repeat(43),
      "0123456789abcdef0123456789abcdef",
    ];
    secrets.forEach((secret) => {
      const text = boundedVendorText(`failed ${secret} afterwards`);
      expect(text).not.toMatch(/hunter|two words|abc|1234|pass|tokenonly/u);
      expect(text).toContain("[redacted]");
      expect(text).toContain("afterwards");
    });
    expect(boundedVendorText("https://user:pass@example.com/x")).toBe(
      "[redacted]example.com/x",
    );
  });

  it("scrubs a secret that a control or format character splits", () => {
    expect(boundedVendorText("failed sk-ab​cdef\u0000ghij here")).toBe(
      "failed [redacted] here",
    );
  });

  it("cuts at exactly 400 characters and marks a longer text", () => {
    expect(boundedVendorText("a ".repeat(200).trim())).toHaveLength(399);
    expect(boundedVendorText(`${"a ".repeat(199)}ab`)).toHaveLength(400);
    const longer = boundedVendorText(`${"a ".repeat(199)}abc`);
    expect(longer).toBe(`${"a ".repeat(199)}ab...`);
    expect(longer).toHaveLength(403);
  });

  it("keeps a surrogate pair whole or drops it at the cut", () => {
    const pair = "\u{1F600}";
    const atCut = boundedVendorText(`${"a ".repeat(199)}a${pair}tail`);
    expect(atCut).toBe(`${"a ".repeat(199)}a...`);
    const before = boundedVendorText(`${"a ".repeat(198)}${pair}tail more`);
    expect(before.startsWith(`${"a ".repeat(198)}${pair}`)).toBe(true);
    expect(before.isWellFormed()).toBe(true);
  });

  it("does not leave a secret that straddles the input bound", () => {
    const text = boundedVendorText(`${"x ".repeat(1020)}${"k".repeat(31)}`);
    expect(text).not.toContain("kkkk");
    expect(text.endsWith("...")).toBe(true);
  });
});

type Logged = { readonly level: string; readonly message: string };

const replaceMaps = (_key: string, value: unknown): unknown =>
  value instanceof Map ? Object.fromEntries(value) : value;

const rejection = (
  error: unknown,
  options?: Parameters<typeof codexRejection>[2],
  minimum: "Debug" | "Info" = "Info",
) => {
  const logged: Logged[] = [];
  const logger = Logger.make(({ logLevel, message }) => {
    logged.push({
      level: logLevel,
      message: JSON.stringify(message, replaceMaps),
    });
  });
  return Effect.runPromise(
    codexRejection("thread/start", error, options).pipe(
      Effect.flip,
      Effect.provideService(References.MinimumLogLevel, minimum),
      Effect.provide(Logger.layer([logger])),
    ),
  ).then((failure) => ({ failure, logged }));
};

const hintFor = (message: string) =>
  rejection({ message }).then(({ failure }) => failure.failure?.message);

describe("a rejection", () => {
  it("logs once, scrubs a vendor code that is a string, and stores only Maia's words", async () => {
    const { failure, logged } = await rejection({
      code: "bad sk-live-12345",
      data: { secret: "sk-data-9999" },
      message: "boom with password=hunter2",
    });
    expect(logged).toHaveLength(1);
    expect(logged[0]?.level).toBe("Warn");
    expect(logged[0]?.message).toContain('"vendorCode":"bad [redacted]"');
    expect(logged[0]?.message).toContain("boom with [redacted]");
    expect(logged[0]?.message).not.toMatch(/sk-|hunter/u);
    expect(failure.failure).toEqual({
      code: "codex_thread_start_rejected",
      message:
        "Codex rejected thread/start. See the Node log for Codex's message.",
    });
  });

  it.each([
    ["a string", "sk-live-12345 broke"],
    ["null", JSON.parse("null") as unknown],
    ["an array", ["sk-live-12345"]],
    ["a number", 42],
  ])("handles an error that is %s", async (_name, error) => {
    const { failure, logged } = await rejection(error);
    expect(logged).toHaveLength(1);
    expect(logged[0]?.message).toContain('"vendorCode":"none"');
    expect(logged[0]?.message).toContain('"vendorMessage":""');
    expect(logged[0]?.message).not.toContain("sk-");
    expect(failure.failure?.code).toBe("codex_thread_start_rejected");
  });

  it("logs a tolerated rejection at debug level, below the Node's default", async () => {
    const error = { code: 1, message: "no" };
    const quiet = { quiet: true };
    const byDefault = await rejection(error, quiet);
    expect(byDefault.logged).toEqual([]);
    const debugging = await rejection(error, quiet, "Debug");
    expect(debugging.logged.map((entry) => entry.level)).toEqual(["Debug"]);
  });

  it("names the sandbox helper only for bwrap or a sandbox exec failure", async () => {
    const sandbox =
      "Codex rejected thread/start. Its sandbox helper failed on this host. See the Node log.";
    expect(await hintFor("bwrap: Failed to make / slave")).toBe(sandbox);
    expect(await hintFor("bubblewrap not found")).toBe(sandbox);
    expect(await hintFor("fs sandbox helper: execvp of codex failed")).toBe(
      sandbox,
    );
    const other = await hintFor("execvp of git failed");
    expect(other).toContain("See the Node log for Codex's message.");
    expect(await hintFor("failed to start sandbox helper")).toBe(other);
  });
});

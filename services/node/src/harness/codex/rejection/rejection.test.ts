import { Cause, Effect, Logger, References } from "effect";
import { describe, expect, it } from "vitest";

import {
  codexRejection,
  codexRejectionCode,
  vendorExcerpt,
} from "./rejection.js";

const PROTOCOL_ERROR_CODE = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u;

/** Example methods Maia sends to Codex, and the failure code each rejection stores. */
const METHOD_CODES = new Map([
  ["account/rateLimits/read", "codex_account_rate_limits_read_rejected"],
  ["account/read", "codex_account_read_rejected"],
  ["config/read", "codex_config_read_rejected"],
  ["initialize", "codex_initialize_rejected"],
  ["mcpServerStatus/list", "codex_mcp_server_status_list_rejected"],
  ["thread/resume", "codex_thread_resume_rejected"],
  ["thread/start", "codex_thread_start_rejected"],
  ["turn/interrupt", "codex_turn_interrupt_rejected"],
  ["turn/start", "codex_turn_start_rejected"],
]);

/** The sandbox failure message, quoting what the vendor said. */
const sandboxSaid = (said: string) =>
  `Codex rejected thread/start: its sandbox helper failed ('maia status' checks the host). It said: "${said}"`;

/** Any other rejection's message, quoting what the vendor said. */
const otherSaid = (said: string) =>
  `Codex rejected thread/start ('maia doctor' checks its account, executable and worker). It said: "${said}"`;

describe("the failure code of a rejected method", () => {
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

type Logged = {
  /** The record's annotations and cause, which another logger could write. */
  readonly context: string;
  readonly level: string;
  readonly message: string;
};

const replaceMaps = (_key: string, value: unknown): unknown =>
  value instanceof Map ? Object.fromEntries(value) : value;

const rejection = (
  error: unknown,
  options?: Parameters<typeof codexRejection>[2],
  minimum: "Debug" | "Info" = "Info",
) => {
  const logged: Logged[] = [];
  const logger = Logger.make(({ cause, fiber, logLevel, message }) => {
    logged.push({
      context: JSON.stringify({
        annotations: fiber.getRef(References.CurrentLogAnnotations),
        cause: Cause.pretty(cause),
      }),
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

/** A synthetic credential with no label or known prefix in front of it. */
const UNLABELLED_CREDENTIAL = "Qz7mP2xK9vL4nR8tW3yB6cJ1";

describe("a rejection", () => {
  it("lets no part of an unlabelled credential in Codex's error reach a log record or the failure", async () => {
    expect(UNLABELLED_CREDENTIAL).toHaveLength(24);
    const error = {
      code: `E${UNLABELLED_CREDENTIAL}`,
      data: { detail: UNLABELLED_CREDENTIAL },
      message: `upstream refused ${UNLABELLED_CREDENTIAL} for this account`,
    };
    const fragments = Array.from({ length: 21 }, (_, start) =>
      UNLABELLED_CREDENTIAL.slice(start, start + 4),
    );
    const warned = await rejection(error);
    const quiet = await rejection(error, { quiet: true }, "Debug");
    [warned, quiet].forEach(({ failure, logged }) => {
      expect(logged).toHaveLength(1);
      expect(JSON.parse(logged[0]?.message ?? "")).toEqual([
        "maia.node.codex_request_rejected",
        {
          cause: "unrecognised",
          method: "thread/start",
          vendorCode: "other",
          vendorExcerpt: "upstream refused [redacted] for this account",
          vendorMessageLength: 58,
        },
      ]);
      const written = JSON.stringify([logged, failure, String(failure)]);
      fragments.forEach((fragment) => {
        expect(written).not.toContain(fragment);
      });
    });
  });

  it("logs once, with the cause class, lengths and a redacted excerpt, and stores Maia's words with that excerpt", async () => {
    const { failure, logged } = await rejection({
      code: -32_603,
      data: { secret: "sk-data-9999" },
      message: "boom with password=hunter2",
    });
    expect(logged).toHaveLength(1);
    expect(logged[0]?.level).toBe("Warn");
    expect(JSON.parse(logged[0]?.message ?? "")).toEqual([
      "maia.node.codex_request_rejected",
      {
        cause: "unrecognised",
        method: "thread/start",
        vendorCode: "-32603",
        vendorExcerpt: "boom with password=[redacted]",
        vendorMessageLength: 26,
      },
    ]);
    expect(failure.failure).toEqual({
      code: "codex_thread_start_rejected",
      message:
        "Codex rejected thread/start ('maia doctor' checks its account, executable and worker). It said: \"boom with password=[redacted]\"",
    });
    expect(JSON.stringify([logged, failure])).not.toContain("hunter2");
  });

  it.each([
    [-32_000, "-32000"],
    [-31_999, "other"],
    [-32_769, "other"],
    [-32_603.5, "other"],
    ["-32603", "other"],
    [undefined, "none"],
  ])("logs a vendor code of %j as %s", async (code, logged) => {
    const result = await rejection({ code, message: "no" });
    expect(result.logged[0]?.message).toContain(`"vendorCode":"${logged}"`);
  });

  it.each([
    ["a string", `${UNLABELLED_CREDENTIAL} broke`],
    ["null", JSON.parse("null") as unknown],
    ["an array", [UNLABELLED_CREDENTIAL]],
    ["a number", 42],
  ])("handles an error that is %s", async (_name, error) => {
    const { failure, logged } = await rejection(error);
    expect(logged).toHaveLength(1);
    expect(logged[0]?.message).toContain('"vendorCode":"none"');
    expect(logged[0]?.message).toContain('"vendorMessageLength":0');
    expect(logged[0]?.message).not.toContain(UNLABELLED_CREDENTIAL);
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

  it("names Maia's worker MCP server when Codex could not start it, with what to check and what the vendor said", async () => {
    const worker =
      "Codex rejected thread/start: Maia's worker MCP server did not start ('maia doctor' checks this install). It said: ";
    const said = await hintFor(
      "error creating thread: Fatal error: Failed to initialize session: required MCP servers failed to initialize: maia_worker: handshaking with MCP server failed: connection closed: initialize response",
    );
    expect(said?.startsWith(`${worker}"error creating thread`)).toBe(true);
    expect(
      await hintFor(
        "required MCP servers failed to initialize: user_server: connection closed",
      ),
    ).not.toContain("worker MCP server");
    const { logged } = await rejection({
      code: -32_603,
      message: "required MCP servers failed to initialize: maia_worker: boom",
    });
    expect(logged[0]?.message).toContain('"cause":"worker_mcp"');
  });

  it("names the sandbox helper only for bwrap or a sandbox exec failure, with what to check and what the vendor said", async () => {
    expect(await hintFor("bwrap: Failed to make / slave")).toBe(
      sandboxSaid("bwrap: Failed to make / slave"),
    );
    expect(await hintFor("bubblewrap not found")).toBe(
      sandboxSaid("bubblewrap not found"),
    );
    expect(await hintFor("fs sandbox helper: execvp of codex failed")).toBe(
      sandboxSaid("fs sandbox helper: execvp of codex failed"),
    );
    expect(await hintFor("execvp of git failed")).toBe(
      otherSaid("execvp of git failed"),
    );
    expect(await hintFor("failed to start sandbox helper")).toBe(
      otherSaid("failed to start sandbox helper"),
    );
    expect(await hintFor("")).toBe(
      "Codex rejected thread/start for a reason Maia does not recognise: run 'maia doctor' to check Codex's account, executable and worker.",
    );
  });

  it("cuts the excerpt so the whole failure fits a stored message", async () => {
    const message = await hintFor(`bwrap: ${"détail ".repeat(60)}`);
    expect(Buffer.byteLength(message ?? "")).toBeLessThanOrEqual(256);
    expect(message).toMatch(
      /^Codex rejected thread\/start: its sandbox helper failed .* said: "bwrap: détail .*…"$/u,
    );
  });
});

describe("the vendor excerpt", () => {
  it("keeps a sandbox failure's cause and drops the home folder's name", () => {
    expect(
      vendorExcerpt(
        "error running sandbox: bwrap: Can't bind mount /home/someone/.cache/x on /newroot/home/someone/.cache/x: No such file or directory",
      ),
    ).toBe(
      "error running sandbox: bwrap: Can't bind mount ~/.cache/x on /newroot~/.cache/x: No such file or directory",
    );
  });

  it("drops environment values, labelled secrets and key-like runs", () => {
    const excerpt = vendorExcerpt(
      `spawn failed: OPENAI_API_KEY=${UNLABELLED_CREDENTIAL} HOME=/home/someone token: abc123 Authorization Bearer xyz, ref ${UNLABELLED_CREDENTIAL.slice(0, 14)}`,
    );
    expect(excerpt).toBe(
      "spawn failed: OPENAI_API_KEY=[redacted] HOME=[redacted] token: [redacted] Authorization [redacted] ref [redacted]",
    );
    Array.from({ length: 21 }, (_, start) =>
      UNLABELLED_CREDENTIAL.slice(start, start + 4),
    ).forEach((fragment) => {
      expect(excerpt).not.toContain(fragment);
    });
  });

  it("flattens control characters and caps the copy at 240 characters", () => {
    expect(vendorExcerpt("line one\n\tline \u001B[31mtwo\u001B[0m\u0007")).toBe(
      "line one line two",
    );
    const long = vendorExcerpt("word ".repeat(200));
    expect(long).toHaveLength(240);
    expect(long.endsWith("…")).toBe(true);
    expect(vendorExcerpt("")).toBe("");
  });
});

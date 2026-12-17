import { createHash } from "node:crypto";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  codexFailureDetail,
  codexSignal,
  codexTurnInput,
  isSupportedCodexVersion,
  requireSupportedCodexVersion,
} from "./session-protocol.js";

/** A synthetic numeric credential, as Codex could echo it in a version. */
const DIGITS = "834729105638472910563847";

const OLDER =
  "Codex is older than 0.153.0, the oldest app-server protocol Maia qualified.";
const UNREADABLE = "Codex reported no version Maia can read.";

const versionOutcome = (userAgent: string) =>
  Effect.runSync(
    requireSupportedCodexVersion({ userAgent }).pipe(
      Effect.match({
        onFailure: (error) => `failed: ${error.message}`,
        onSuccess: (version) => `version: ${version}`,
      }),
    ),
  );

describe("Codex's reported version", () => {
  it("refuses an older version in Maia's words", () => {
    expect(versionOutcome("maia_node/0.152.9")).toBe(
      "failed: Codex is older than 0.153.0, the oldest app-server protocol Maia qualified.",
    );
  });

  it.each([
    ["0.153.0 (Mac OS 15.6.0; arm64)", "version: 0.153.0"],
    ["0.152.9 (test)", `failed: ${OLDER}`],
    ["0.153.0-alpha.1 (Mac OS 15.6.0; arm64)", `failed: ${OLDER}`],
    ["0.153.1-beta.1 (test)", "version: 0.153.1-beta.1"],
    ["0.153.0+build.1 (test)", "version: 0.153.0+build.1"],
    ["0.153.00 (test)", `failed: ${UNREADABLE}`],
    ["01.0.0 (test)", `failed: ${UNREADABLE}`],
    ["1.garbage (test)", `failed: ${UNREADABLE}`],
    ["0.153.0garbage (test)", `failed: ${UNREADABLE}`],
    ["0.153.0.1 (test)", `failed: ${UNREADABLE}`],
    [
      `0.153.1-beta.${"a".repeat(16)} (test)`,
      `version: 0.153.1-beta.${"a".repeat(16)}`,
    ],
  ])("reads maia_node/%s by SemVer: %s", (agent, outcome) => {
    expect(versionOutcome(`maia_node/${agent}`)).toBe(outcome);
  });

  it.each([
    `${DIGITS}.0.0`,
    `0.${DIGITS}.0`,
    `0.0.${DIGITS}`,
    `0.153.0+${DIGITS}`,
    `0.153.1-${DIGITS}`,
    `0.153.1-rc.123456`,
    `0.153.1-beta.${"a".repeat(17)}`,
  ])("repeats no part of an overlong version, such as %s", (version) => {
    expect(versionOutcome(`maia_node/${version}`)).toBe(
      "failed: Codex reported no version Maia can read.",
    );
  });
});

const connectionFailure = (httpStatusCode: unknown) =>
  codexFailureDetail({
    codexErrorInfo: { httpConnectionFailed: { httpStatusCode } },
  });

describe("an HTTP status in Codex's error", () => {
  it("names a real HTTP status", () => {
    expect(connectionFailure(404).message).toBe(
      "Codex could not reach the model provider (HTTP 404).",
    );
  });

  it.each([-401, 600, 503.5])(
    "repeats no other number, such as %s",
    (status) => {
      expect(connectionFailure(status)).toEqual({
        code: "connection_failed",
        message: "Codex could not reach the model provider.",
      });
    },
  );
});

describe("a model the provider does not serve", () => {
  const refusal = {
    codexErrorInfo: "badRequest",
    message: "The 'model-x' model is not supported with this account.",
  };

  it("names the Session's model and keeps none of Codex's text", () => {
    expect(codexFailureDetail(refusal, "model-x")).toEqual({
      code: "model_rejected",
      message:
        "The model provider does not serve model 'model-x'. Pick a model the account serves.",
    });
    expect(
      codexFailureDetail({ message: "model_not_found: no such model" }).code,
    ).toBe("model_rejected");
  });

  it("reads Codex's own class for a model no configured provider serves", () => {
    expect(
      codexFailureDetail(
        {
          codexErrorInfo: "modelNotFound",
          message: "unknown provider for model gpt-5.5",
        },
        "gpt-5.5",
      ),
    ).toEqual({
      code: "model_rejected",
      message:
        "The model provider does not serve model 'gpt-5.5'. Pick a model the account serves.",
    });
  });

  it("cuts an overlong model and keeps the structured class of any other error", () => {
    expect(
      codexFailureDetail(refusal, "m".repeat(256)).message.length,
    ).toBeLessThanOrEqual(256);
    expect(
      codexFailureDetail({
        codexErrorInfo: "unauthorized",
        message: "model not supported",
      }).code,
    ).toBe("authentication_failed");
    expect(
      codexFailureDetail({ codexErrorInfo: "badRequest", message: "bad" }).code,
    ).toBe("request_rejected");
  });
});

describe("Codex signals", () => {
  const retry429 = {
    error: { message: "stream disconnected: 429 Too Many Requests" },
    willRetry: true,
  };
  const compaction = { item: { id: "item_1", type: "contextCompaction" } };

  it.each([
    ["a retried 429", "error", retry429, { set: "rate_limited" }],
    [
      "a 429 that will not retry",
      "error",
      { ...retry429, willRetry: false },
      undefined,
    ],
    [
      "a retried lost connection",
      "error",
      { error: { message: "stream disconnected" }, willRetry: true },
      undefined,
    ],
    [
      "a usage limit",
      "error",
      {
        error: { codexErrorInfo: "usageLimitExceeded" },
        willRetry: false,
      },
      undefined,
    ],
    ["compaction starts", "item/started", compaction, { set: "compacting" }],
    [
      "compaction ends",
      "item/completed",
      compaction,
      { clear: "compacting", compacted: { trigger: "auto" } },
    ],
    [
      "a message item",
      "item/completed",
      { item: { text: "hi", type: "agentMessage" } },
      { clear: "rate_limited" },
    ],
    ["a quota update", "account/rateLimits/updated", {}, undefined],
    ["a thread status without a type", "thread/status/changed", {}, undefined],
    ["an item without a type", "item/started", {}, undefined],
    [
      "an item of a type it does not know",
      "item/completed",
      { item: { type: "futureItem" } },
      undefined,
    ],
    [
      "a thread status it knows",
      "thread/status/changed",
      { status: { type: "active" } },
      { clear: "unknown" },
    ],
    [
      "a thread status it does not know",
      "thread/status/changed",
      { status: { type: "hibernating" } },
      { name: "thread_status:hibernating", set: "unknown" },
    ],
    [
      "a thread status of this thread",
      "thread/status/changed",
      { status: { type: "hibernating" }, threadId: "thread_1" },
      { name: "thread_status:hibernating", set: "unknown" },
    ],
    [
      "a thread status of another thread",
      "thread/status/changed",
      { status: { type: "hibernating" }, threadId: "thread_2" },
      undefined,
    ],
  ] as const)("maps %s", (...row) => {
    expect(codexSignal(row[1], row[2], { threadId: "thread_1" })).toEqual(
      row[3],
    );
  });

  it("names a compaction a /compact turn ran manual, without token counts Codex does not report", () => {
    expect(
      codexSignal("item/completed", compaction, {
        compaction: true,
        threadId: "thread_1",
      }),
    ).toEqual({ clear: "compacting", compacted: { trigger: "manual" } });
  });
});

describe("Codex turn input", () => {
  it("sends the text alone for a turn without files", () => {
    expect(codexTurnInput("hi")).toEqual([{ text: "hi", type: "text" }]);
  });

  it("sends each file after the text as an image data URL", () => {
    const png = new Uint8Array(Buffer.from("89504E47", "hex"));
    expect(
      codexTurnInput("look", [
        { content: png, mediaType: "image/png", name: "shot.png" },
      ]),
    ).toEqual([
      { text: "look", type: "text" },
      { type: "image", url: "data:image/png;base64,iVBORw==" },
    ]);
  });

  it("sends a page or a drawing as its text under a header that names its digest", () => {
    const page = new TextEncoder().encode("<p>chart</p>");
    const [, block] = codexTurnInput("see", [
      { content: page, mediaType: "text/html", name: "chart.html" },
    ]);
    expect(block).toEqual({
      text: `Attached file "chart.html" (text/html, sha256 ${createHash("sha256").update(page).digest("hex")}):\n<p>chart</p>`,
      type: "text",
    });
  });
});

describe("the oldest Codex Maia supports", () => {
  it.each([
    ["0.153.0", true],
    ["0.152.9", false],
    ["0.153.0-alpha.1", false],
    ["0.153.1-beta.1", true],
    ["0.153.0+build.1", true],
    ["0.154.0-alpha.1", true],
    ["1.garbage", false],
    ["0.154.garbage", false],
    ["127.0.0.1", false],
  ])(
    "ranks %s by SemVer 2.0.0 precedence: supported %s",
    (version, supported) => {
      expect(isSupportedCodexVersion(version)).toBe(supported);
    },
  );
});

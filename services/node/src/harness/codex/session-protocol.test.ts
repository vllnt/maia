import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  codexFailureDetail,
  requireSupportedCodexVersion,
} from "./session-protocol.js";

/** A synthetic numeric credential, as Codex could echo it in a version. */
const DIGITS = "834729105638472910563847";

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

  it.each([`${DIGITS}.0.0`, `0.${DIGITS}.0`, `0.0.${DIGITS}`])(
    "repeats no part of an overlong version, such as %s",
    (version) => {
      expect(versionOutcome(`maia_node/${version}`)).toBe(
        "failed: Codex reported no version Maia can read.",
      );
    },
  );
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

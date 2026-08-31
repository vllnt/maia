import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../../../runtime/errors.js";

import {
  exactCodexSessionAuthorization,
  hasDurableCodexTurnAuthorization,
  requireCodexTurnDispatchAuthority,
} from "./codex-turn-authority.js";
import { withTurnSourceCandidateTestAuthority } from "./source-candidate-authority.js";

const activeAuthorization = {
  adapterVersion: "codex-app-server-v1",
  executablePath: "/usr/bin/codex",
  executableSha256: "a".repeat(64),
  ownerKinds: ["codex-probe", "codex-session"] as const,
  planDigest: "b".repeat(64),
  planId: "plan_codex_turn",
  revision: "1",
  sandboxPolicyRevision: "adr-009-codex-sandbox-v1",
  state: "active" as const,
  vouchPolicyRevision: "adr-009-codex-vouch-v1",
};

describe("codex turn authority", () => {
  it("accepts the exact active Codex session authorization", () => {
    expect(exactCodexSessionAuthorization(activeAuthorization)).toBe(true);
  });

  it("rejects inactive, probe-only, and policy-mismatched authorizations", () => {
    expect(
      exactCodexSessionAuthorization({
        ...activeAuthorization,
        state: "revoked",
      }),
    ).toBe(false);
    expect(
      exactCodexSessionAuthorization({
        ...activeAuthorization,
        ownerKinds: ["codex-probe"],
      }),
    ).toBe(false);
    expect(
      exactCodexSessionAuthorization({
        ...activeAuthorization,
        adapterVersion: "codex-app-server-v0",
      }),
    ).toBe(false);
  });

  it("treats missing durable authorization as absent", async () => {
    await expect(
      Effect.runPromise(
        hasDurableCodexTurnAuthorization({
          database: {},
        }),
      ),
    ).resolves.toBe(false);
  });

  it("accepts the exact internal test authority without reading storage", async () => {
    await withTurnSourceCandidateTestAuthority((authority) =>
      expect(
        Effect.runPromise(
          hasDurableCodexTurnAuthorization({
            database: {
              showCodexIntegrationAuthorization: () =>
                Effect.fail(
                  makeNodeRuntimeError(
                    "internal_error",
                    "Durable authorization must not be read for test authority.",
                  ),
                ),
            },
            turnSourceCandidateTestAuthority: authority,
          }),
        ),
      ).resolves.toBe(true),
    );
  });

  it("fails closed when dispatch is requested without authority", async () => {
    const failure = await Effect.runPromise(
      requireCodexTurnDispatchAuthority({
        database: {
          showCodexIntegrationAuthorization: () =>
            Effect.succeed({
              authorization: {
                ...activeAuthorization,
                ownerKinds: ["codex-probe"],
              },
            }),
        },
      }).pipe(Effect.flip),
    );
    expect(failure).toMatchObject({
      code: "command_not_implemented",
      message: "Codex turns are not release-enabled by this node.",
    });
  });
});

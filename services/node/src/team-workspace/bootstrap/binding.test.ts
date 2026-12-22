import { Effect } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { describe, expect, it } from "vitest";

import {
  bootstrapApplyRequest,
  bootstrapBinding,
  sequentialCrypto,
} from "../testing/bootstrap-database.js";

import {
  applyRequestDigest,
  type BootstrapBinding,
  bootstrapDigest,
  reserveIdentities,
  reservePreviewId,
} from "./binding.js";

const REQUEST_CHANGES: Readonly<
  Record<keyof typeof bootstrapApplyRequest, string>
> = {
  commandId: "command_other",
  inputDigest: `sha256:${"d".repeat(64)}`,
  ownerDisplayName: "Grace Hopper",
  previewId: "preview_other",
  workspaceName: "Compilers",
};

const CHANGES: Readonly<Record<keyof BootstrapBinding, string>> = {
  clientId: "client_other",
  commandId: "command_other",
  deviceId: "device_other",
  nodeEpoch: "epoch_other",
  nodeId: "node_other",
  ownerDisplayName: "Grace Hopper",
  teamWorkspaceId: "team_workspace_other",
  userId: "user_other",
  workspaceName: "Compilers",
};

describe("bootstrap binding", () => {
  it("digests the same binding to the same sha256 value", () => {
    expect(bootstrapDigest(bootstrapBinding)).toMatch(/^sha256:[a-f0-9]{64}$/u);
    expect(bootstrapDigest({ ...bootstrapBinding })).toBe(
      bootstrapDigest(bootstrapBinding),
    );
  });

  it.each(Object.entries(CHANGES))(
    "changes the digest when %s changes",
    (field, value) => {
      expect(bootstrapDigest({ ...bootstrapBinding, [field]: value })).not.toBe(
        bootstrapDigest(bootstrapBinding),
      );
    },
  );

  it("digests the same apply request to the same journal value", () => {
    expect(applyRequestDigest(bootstrapApplyRequest)).toMatch(
      /^[a-f0-9]{64}$/u,
    );
    expect(applyRequestDigest({ ...bootstrapApplyRequest })).toBe(
      applyRequestDigest(bootstrapApplyRequest),
    );
  });

  it.each(Object.entries(REQUEST_CHANGES))(
    "changes the apply request digest when %s changes",
    (field, value) => {
      expect(
        applyRequestDigest({ ...bootstrapApplyRequest, [field]: value }),
      ).not.toBe(applyRequestDigest(bootstrapApplyRequest));
    },
  );

  it("reserves five distinct identities and a distinct preview identifier", async () => {
    const identities = await Effect.runPromise(
      Effect.gen(function* () {
        const reserved = yield* reserveIdentities;
        return { preview: yield* reservePreviewId, reserved };
      }).pipe(
        Effect.provideService(SecureRandom.SecureRandom, sequentialCrypto()),
      ),
    );

    const values = [...Object.values(identities.reserved), identities.preview];
    expect(new Set(values).size).toBe(6);
    expect(identities.reserved.clientId).toMatch(/^client_[a-f0-9]{32}$/u);
    expect(identities.reserved.teamWorkspaceId).toMatch(
      /^team_workspace_[a-f0-9]{32}$/u,
    );
    expect(identities.preview).toMatch(/^preview_[a-f0-9]{32}$/u);
  });
});

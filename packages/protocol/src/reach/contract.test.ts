import { describe, expect, it } from "vitest";

import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import {
  reachConfirmParametersSchema,
  reachConfirmResultSchema,
  reachPreviewParametersSchema,
  reachPreviewResultSchema,
  reachShowResultSchema,
} from "./index.js";

const change = { bind: { address: "100.64.0.7", port: 7788 } };
const confirmation = {
  change,
  commandId: "cmd-1",
  inputDigest: "a".repeat(64),
  proof: "A".repeat(43),
  revision: "0",
  validUntil: "2026-11-19T10:00:30.000Z",
};

describe("reach contract", () => {
  it("takes a bind, or no bind to turn reach off", () => {
    [change, {}].forEach((value) => {
      expect(
        reachPreviewParametersSchema.safeParse({
          change: value,
          commandId: "cmd-1",
        }).success,
      ).toBe(true);
    });
  });

  it("refuses a port below 1024, above 65535 or a non-IPv4 address", () => {
    [
      { address: "100.64.0.7", port: 80 },
      { address: "100.64.0.7", port: 65_536 },
      { address: "100.64.0.7", port: 7788.5 },
      { address: "fd00::1", port: 7788 },
      { address: "host.example", port: 7788 },
    ].forEach((bind) => {
      expect(
        reachPreviewParametersSchema.safeParse({
          change: { bind },
          commandId: "cmd-1",
        }).success,
      ).toBe(false);
    });
  });

  it("carries the proof of a preview into the confirmation that repeats it", () => {
    expect(
      reachPreviewResultSchema.safeParse({
        ...confirmation,
        method: "node.reach.preview",
      }).success,
    ).toBe(true);
    expect(reachConfirmParametersSchema.safeParse(confirmation).success).toBe(
      true,
    );
    [
      { proof: "short" },
      { inputDigest: "sha256:abc" },
      { validUntil: "tomorrow" },
      { revision: "-1" },
    ].forEach((patch) => {
      expect(
        reachConfirmParametersSchema.safeParse({ ...confirmation, ...patch })
          .success,
      ).toBe(false);
    });
  });

  it("names the cleartext transport of a bind in the preview, and only that value", () => {
    const preview = { ...confirmation, method: "node.reach.preview" };
    expect(
      reachPreviewResultSchema.parse({
        ...preview,
        transport: "cleartext-http",
      }),
    ).toMatchObject({ transport: "cleartext-http" });
    ["https", "", 1].forEach((transport) => {
      expect(
        reachPreviewResultSchema.safeParse({ ...preview, transport }).success,
      ).toBe(false);
    });
    expect(reachPreviewResultSchema.parse(preview)).not.toHaveProperty(
      "transport",
    );
  });

  it("reports the live listener state in a show and a confirmation", () => {
    ["failed", "listening", "off"].forEach((state) => {
      expect(
        reachShowResultSchema.safeParse({
          code: state === "failed" ? "address_in_use" : undefined,
          method: "node.reach.show",
          revision: "1",
          state,
        }).success,
      ).toBe(true);
    });
    expect(
      reachConfirmResultSchema.safeParse({
        applied: { state: "listening" },
        bind: change.bind,
        method: "node.reach.confirm",
        receiptId: "receipt-1",
        replayed: false,
        revision: "1",
      }).success,
    ).toBe(true);
    expect(
      reachShowResultSchema.safeParse({
        method: "node.reach.show",
        revision: "1",
        state: "open",
      }).success,
    ).toBe(false);
    // A replay reports the live state too.
    expect(
      reachConfirmResultSchema.safeParse({
        method: "node.reach.confirm",
        receiptId: "receipt-1",
        replayed: true,
        revision: "1",
      }).success,
    ).toBe(false);
  });

  it("joins the Node request and result unions", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "node.reach.show",
        parameters: {},
      }).success,
    ).toBe(true);
    expect(
      localNodeSuccessResultSchema.safeParse({
        method: "node.reach.show",
        revision: "0",
        state: "off",
      }).success,
    ).toBe(true);
  });
});

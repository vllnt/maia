import { describe, expect, it } from "vitest";

import { MAIA_FEATURE_OPERATIONS } from "../../feature/index.js";
import { localNodeRequestPayloadSchema } from "../../local-node/index.js";

import {
  sessionPlacementShowParametersSchema as parameters,
  sessionPlacementShowResultSchema as result,
} from "./contract.js";

const ready = {
  capacity: {
    activeSessions: 1,
    host: {
      diskFreePercent: 41,
      loadPerCpu: 0.4,
      memoryAvailablePercent: 63,
      observedAt: "2026-10-03T12:00:00.000Z",
    },
    maximumActiveSessions: 8,
  },
  executor: { accounts: 2, id: "codex-cli", registered: true },
  login: "signed-in",
  method: "session.placement.show",
  ready: true,
} as const;

const refused = {
  ...ready,
  executor: { ...ready.executor, accounts: 0 },
  login: "signed-out",
  ready: false,
  reason: "Every codex-cli account is disabled or signed out.",
  refusal: { code: "configuration_invalid" },
} as const;

const disk = { code: "saturated", resource: "disk", saturation: "host" };
const refusedWith = (refusal: unknown) => ({ ...refused, refusal });

describe("session.placement.show contract", () => {
  it("takes one executor id and nothing else", () => {
    expect(parameters.parse({ executor: "codex-cli" })).toEqual({
      executor: "codex-cli",
    });
    [{}, { executor: "" }, { executor: "Codex" }, { executor: "a", extra: 1 }]
      .map((invalid) => parameters.safeParse(invalid).success)
      .forEach((accepted) => {
        expect(accepted).toBe(false);
      });
  });

  it("answers the three fields: capacity, executor availability and sign-in", () => {
    expect(result.parse(ready)).toEqual(ready);
    expect(result.parse(refused)).toEqual(refused);
    const { host: _host, ...withoutHost } = ready.capacity;
    expect(result.parse({ ...ready, capacity: withoutHost }).capacity).toEqual(
      withoutHost,
    );
  });

  it("names the limit that refuses as fields, with its figures together", () => {
    [
      { ...disk, measured: 8, required: 10 },
      disk,
      { code: "saturated", measured: 8, required: 8 },
      { code: "saturated", saturation: "account" },
      { code: "held" },
    ].forEach((refusal) => {
      expect(result.parse(refusedWith(refusal)).refusal).toEqual(refusal);
    });
    [
      { ...disk, measured: 8 },
      { ...disk, required: 10 },
      { ...disk, measured: -1, required: 10 },
      { ...disk, measured: 8, required: -1 },
      { code: "held", measured: 1, required: 1 },
      { ...disk, measured: 8, reason: "Disk is short.", required: 10 },
      { ...disk, path: "/var/lib/maia" },
      {},
    ]
      .map((invalid) => result.safeParse(refusedWith(invalid)).success)
      .forEach((accepted) => {
        expect(accepted).toBe(false);
      });
  });

  it("holds a refusal to the rules of the error a create fails with", () => {
    [
      { code: "held", saturation: "account" },
      { code: "saturated", saturation: "disk" },
      { code: "saturated", resource: "network", saturation: "host" },
      { code: "saturated", resource: "disk" },
      { code: "saturated", resource: "disk", saturation: "account" },
      { code: "saturated", saturation: "host" },
      { code: "Not A Code" },
    ]
      .map((invalid) => result.safeParse(refusedWith(invalid)).success)
      .forEach((accepted) => {
        expect(accepted).toBe(false);
      });
  });

  it("carries a reason and a refusal exactly when the Node is not ready", () => {
    const { reason: _reason, ...silent } = refused;
    const { refusal: _refusal, ...unnamed } = refused;
    [
      silent,
      unnamed,
      { ...ready, reason: "Why not." },
      { ...ready, refusal: { code: "held" } },
      { ...ready, login: "maybe" },
      { ...ready, capacity: { ...ready.capacity, maximumActiveSessions: 0 } },
      {
        ...ready,
        capacity: {
          ...ready.capacity,
          host: { ...ready.capacity.host, memoryAvailablePercent: 101 },
        },
      },
    ]
      .map((invalid) => result.safeParse(invalid).success)
      .forEach((accepted) => {
        expect(accepted).toBe(false);
      });
  });

  it("is a CLI-only read with no receipt, so the preview writes nothing", () => {
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "session.placement.show",
        parameters: { executor: "codex-cli" },
      }).method,
    ).toBe("session.placement.show");
    const operation = MAIA_FEATURE_OPERATIONS.find(
      ({ method }) => method === "session.placement.show",
    );
    expect(operation?.policy).toMatchObject({
      confirmation: "none",
      effectClass: "none",
      idempotency: "none",
      receipt: "none",
      risk: "read",
    });
    expect([
      operation?.projections.cli,
      operation?.projections.coordinator,
    ]).toEqual([true, false]);
  });
});

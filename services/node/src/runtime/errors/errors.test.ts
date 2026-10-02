import {
  INTERACTION_EXPIRED_ERROR_CODE,
  PORT_LEASE_ERROR_CODES,
} from "@maiaos/protocol";
import { Schema } from "effect";
import { expect, it } from "vitest";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  nodeRuntimeErrorCodeSchema,
} from "./errors.js";

it("retains the protocol-owned interaction expiry code across the storage error boundary", () => {
  expect(INTERACTION_EXPIRED_ERROR_CODE).toBe("interaction_expired");
  expect(
    Schema.is(nodeRuntimeErrorCodeSchema)(INTERACTION_EXPIRED_ERROR_CODE),
  ).toBe(true);
  const error = makeNodeRuntimeError(
    INTERACTION_EXPIRED_ERROR_CODE,
    "The interaction has expired.",
  );
  expect(error.retryable).toBe(false);
  expect(
    asNodeRuntimeError(error, "storage_failed", "The operation failed."),
  ).toBe(error);
  expect(
    Schema.is(nodeRuntimeErrorCodeSchema)("interaction_wake_authorized"),
  ).toBe(false);
});

it("carries every protocol-owned port lease code across the storage error boundary", () => {
  PORT_LEASE_ERROR_CODES.forEach((code) => {
    expect(Schema.is(nodeRuntimeErrorCodeSchema)(code)).toBe(true);
  });
  const exhausted = makeNodeRuntimeError(
    "port_pool_exhausted",
    "No free port is left.",
    true,
  );
  expect(
    asNodeRuntimeError(exhausted, "storage_failed", "The operation failed."),
  ).toBe(exhausted);
});

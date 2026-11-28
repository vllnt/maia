import { MAIA_FEATURE_OPERATIONS } from "@maiaos/protocol/feature-registry";
import { describe, expect, it } from "vitest";

import {
  INSTALL_UNAVAILABLE,
  PAIR_UNAVAILABLE,
  REGISTER_UNAVAILABLE,
  removeUnavailable,
} from "../../preview-shell/settings/machines";

/**
 * The machine changes the screens show as a CLI line and an empty state,
 * because a browser session may not call them (`projections.paired: false`).
 * The connection guard forbids calling them from browser code. When the
 * runtime pairs one, this test fails: wire its preview → confirm → receipt
 * flow in `shell-data/machines`, then drop it from this list.
 */
const WAITING = [
  REGISTER_UNAVAILABLE,
  removeUnavailable("build-box").unavailable,
  INSTALL_UNAVAILABLE,
  PAIR_UNAVAILABLE,
];

const pairedOf = (method: string): boolean | undefined =>
  MAIA_FEATURE_OPERATIONS.find((entry) => entry.method === method)?.projections
    .paired;

describe("machine changes waiting for the paired surface", () => {
  it.each(WAITING.map(({ operation }) => operation))(
    "%s stays unpaired; once paired, wire its flow and remove it here",
    (operation) => {
      const family = operation.replace(/\.preview\/confirm$/u, "");
      expect(family).not.toBe(operation);
      expect([
        pairedOf(`${family}.preview`),
        pairedOf(`${family}.confirm`),
      ]).toEqual([false, false]);
    },
  );
});

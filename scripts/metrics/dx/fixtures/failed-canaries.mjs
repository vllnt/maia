import { readFileSync } from "node:fs";
import { URL } from "node:url";

/**
 * @typedef {Readonly<{ instanceId: string; version: string }>} Answer
 * @typedef {Readonly<{ install: Readonly<{ previous: string; reported: ReadonlyArray<Readonly<{ after: Answer; before: Answer; node: string }>> }> }>} Ship
 */

const ship = /** @type {Ship} */ (
  JSON.parse(readFileSync(new URL("ship-result.json", import.meta.url), "utf8"))
);
const [first, second] = ship.install.reported;
const oneFailed = { failedOrRolledBack: 1, updated: 1 };

/** @param {Answer | undefined} after what the second Node answered after the update */
const secondAnswered = (after) => ({
  install: { ...ship.install, reported: [first, { ...second, after }] },
  updates: oneFailed,
});

/**
 * The canaries that failed, each as the changes to `ship-result.json` and
 * what a report of it counts: a Session dropped by an update that reached
 * both Nodes, a Node whose update failed (the same process answers at the
 * previous version), and a Node that rolled back (a new process does).
 * @type {Readonly<Record<string, Readonly<{ counts: string; ship: object }>>>}
 */
export const failedCanaries = Object.freeze({
  dropped: {
    counts: "1 dropped Session",
    ship: { sessions: { after: 1, before: 2, dropped: 1 } },
  },
  failed: {
    counts: "1 failed or rolled-back update",
    ship: secondAnswered(second?.before),
  },
  rolledBack: {
    counts: "1 failed or rolled-back update",
    ship: secondAnswered({
      instanceId: second?.after.instanceId ?? "",
      version: ship.install.previous,
    }),
  },
});

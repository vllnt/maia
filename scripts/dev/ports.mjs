import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";

/**
 * Every checkout owns one block of loopback ports, so parallel worktrees
 * never share one. Blocks sit at 20000-29999, below the ports the OS hands
 * out to outgoing connections (Linux from 32768, macOS from 49152) and
 * Kubernetes' NodePort range (from 30000), so a dev server never races a
 * random client socket. `pnpm dev:worktree create`
 * records a dev worktree's slot (isolation.mjs); other checkouts derive it
 * from their path. Each block holds the fixed dev-server ports and, from
 * `leaseOffset` on, the range the worktree's dev Node leases to Sessions
 * (`port_range` in its config.toml). Nothing takes the block's first port: Desktop
 * development runs no listener.
 */

/** @typedef {Readonly<{ clientE2e: number; first: number; last: number; nodeLeaseRange: string; slot: number; webDevelopment: number; webDevelopmentFront: number; webE2e: number; webE2eFront: number }>} PortBlock */

export const portBlockBase = 20_000;
export const portBlockSize = 100;
export const portSlotCount = 100;
const leaseOffset = 10;

/** @param {unknown} slot @returns {slot is number} */
export const isPortSlot = (slot) =>
  Number.isSafeInteger(slot) &&
  /** @type {number} */ (slot) >= 0 &&
  /** @type {number} */ (slot) < portSlotCount;

/** The slot a checkout without a record uses. @param {string} root */
export const hashedPortSlot = (root) =>
  createHash("sha256").update(realpathSync(root)).digest().readUInt32BE(0) %
  portSlotCount;

/** @param {number} slot @returns {PortBlock} */
export const portBlock = (slot) => {
  if (!isPortSlot(slot)) {
    throw new Error(
      `Port slot ${String(slot)} is outside 0-${String(portSlotCount - 1)}.`,
    );
  }
  const first = portBlockBase + slot * portBlockSize;
  const last = first + portBlockSize - 1;
  return {
    clientE2e: first + 1,
    first,
    last,
    nodeLeaseRange: `${String(first + leaseOffset)}-${String(last)}`,
    slot,
    webDevelopment: first + 2,
    webDevelopmentFront: first + 5,
    webE2e: first + 6,
    webE2eFront: first + 7,
  };
};

/**
 * The first slot from `preferred` on, wrapping, that no other checkout
 * holds.
 * @param {number} preferred @param {ReadonlySet<number>} taken
 */
export const freePortSlot = (preferred, taken) => {
  const slot = Array.from(
    { length: portSlotCount },
    (_, step) => (preferred + step) % portSlotCount,
  ).find((candidate) => !taken.has(candidate));
  if (slot === undefined) {
    throw new Error(
      `All ${String(portSlotCount)} port blocks are taken; remove a worktree with pnpm dev:worktree remove or pnpm dev:clean.`,
    );
  }
  return slot;
};

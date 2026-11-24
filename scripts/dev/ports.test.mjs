import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  freePortSlot,
  hashedPortSlot,
  portBlock,
  portSlotCount,
} from "./ports.mjs";

void test("keeps every block apart and below the OS ephemeral ports", () => {
  assert.deepEqual(portBlock(0), {
    clientE2e: 20_001,
    desktopDevelopment: 20_000,
    first: 20_000,
    last: 20_099,
    nodeLeaseRange: "20010-20099",
    slot: 0,
    webDevelopment: 20_002,
    webDevelopmentFront: 20_005,
    webE2e: 20_006,
    webE2eFront: 20_007,
  });
  const last = portBlock(portSlotCount - 1);
  assert.equal(last.last, 29_999);
  assert.ok(last.last < 30_000, "below Kubernetes' NodePort range");
  [-1, portSlotCount, 1.5, Number.NaN].forEach((slot) => {
    assert.throws(() => portBlock(slot), /outside 0-99/u);
  });
});

void test("takes the first free slot from the preferred one, wrapping", () => {
  assert.equal(freePortSlot(5, new Set()), 5);
  assert.equal(freePortSlot(5, new Set([5, 6])), 7);
  assert.equal(
    freePortSlot(portSlotCount - 1, new Set([portSlotCount - 1])),
    0,
  );
  const all = new Set(Array.from({ length: portSlotCount }, (_, slot) => slot));
  assert.throws(() => freePortSlot(0, all), /port blocks are taken/u);
});

void test("hashes a checkout's real path to one stable slot", (context) => {
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "maia-ports-")));
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  const link = join(sandbox, "link");
  symlinkSync(sandbox, link, "dir");
  const slot = hashedPortSlot(sandbox);
  assert.equal(hashedPortSlot(link), slot);
  assert.ok(Number.isSafeInteger(slot) && slot >= 0 && slot < portSlotCount);
});

import { lstat, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { NativeProcessHostArtifactLease } from "./artifact.js";
import { verifyArtifactBinding } from "./binding.js";

const changed = "The native process-host artifact identity changed.";

const leaseOf = async (
  path: string,
): Promise<NativeProcessHostArtifactLease> => {
  const metadata = await lstat(path, { bigint: true });
  return {
    changedAtNanoseconds: metadata.ctimeNs,
    descriptor: 0,
    device: metadata.dev,
    inode: metadata.ino,
    modifiedAtNanoseconds: metadata.mtimeNs,
    path,
    sha256: "a".repeat(64),
    size: metadata.size,
    targetTriple: "linux-x64",
  };
};

const refusal = (lease: NativeProcessHostArtifactLease) =>
  Effect.runPromise(Effect.flip(verifyArtifactBinding(lease)));

describe("native process-host artifact binding", () => {
  let folder = "";
  let path = "";

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "maia-binding-"));
    path = join(folder, "helper");
    await writeFile(path, "helper bytes");
  });

  afterEach(async () => {
    await rm(folder, { force: true, recursive: true });
  });

  it("accepts the file the lease opened", async () => {
    await Effect.runPromise(verifyArtifactBinding(await leaseOf(path)));
  });

  it.each([
    "changedAtNanoseconds",
    "device",
    "inode",
    "modifiedAtNanoseconds",
    "size",
  ] as const)("refuses a lease that disagrees on %s", async (field) => {
    const lease = await leaseOf(path);
    const error = await refusal({ ...lease, [field]: lease[field] + 1n });
    expect(error.message).toBe(changed);
  });

  it("refuses a file replaced at the same path", async () => {
    const lease = await leaseOf(path);
    await writeFile(join(folder, "other"), "helper bytes");
    await rename(join(folder, "other"), path);
    const error = await refusal(lease);
    expect(error.message).toBe(changed);
  });

  it("refuses a file that is gone", async () => {
    const lease = await leaseOf(path);
    await rm(path);
    const error = await refusal(lease);
    expect(error.message).toBe(changed);
  });
});

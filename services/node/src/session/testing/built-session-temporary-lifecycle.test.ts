import { spawn } from "node:child_process";
import { access, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { useTestChildren } from "./built-session-children.js";
import {
  BUILT_SESSION_CLEANUP_DEADLINE_MS,
  BuiltSessionTemporaryLifecycleFailure,
  builtSessionTestBudgetMs,
  createOwnedBuiltSessionRoot,
  createOwnedBuiltSessionRuntime,
  createOwnedTurnTestBinariesDirectory,
  disposeFinishedOwnedBuiltSessionTemporaries,
  disposeTurnSourceCandidateTestExecutables,
  inspectOwnedBuiltSessionTemporary,
  listBuiltSessionTemporaryOccupants,
  listOwnedBuiltSessionTemporaries,
  releaseOwnedBuiltSessionTemporary,
  removeOwnedBuiltSessionTemporary,
  retainOwnedBuiltSessionTemporary,
  shutdownBuiltSessionNode,
  startBuiltSessionNode,
  trackOwnedBuiltSessionChild,
  withSessionTestDeadline,
} from "./built-session-node.js";

const children = useTestChildren();

const expectRefusedCleanup = async (
  path: string,
  reason: BuiltSessionTemporaryLifecycleFailure["reason"],
): Promise<void> => {
  await expect(removeOwnedBuiltSessionTemporary(path)).rejects.toMatchObject({
    reason,
  });
};

describe("built session owned temp lifecycle", () => {
  afterAll(async () => {
    const owned = listOwnedBuiltSessionTemporaries();
    await disposeTurnSourceCandidateTestExecutables();
    await disposeFinishedOwnedBuiltSessionTemporaries();
    expect(
      listOwnedBuiltSessionTemporaries().filter((record) => !record.removed),
    ).toEqual([]);
    await Promise.all(
      owned.map(async (record) => {
        expect(inspectOwnedBuiltSessionTemporary(record.path)?.removed).toBe(
          true,
        );
        await expect(access(record.path)).rejects.toMatchObject({
          code: "ENOENT",
        });
      }),
    );
  });

  it("removes only an owned session root and is idempotent", async () => {
    const root = await createOwnedBuiltSessionRoot();
    expect(inspectOwnedBuiltSessionTemporary(root)).toMatchObject({
      kind: "session-root",
      removed: false,
    });
    await removeOwnedBuiltSessionTemporary(root);
    await expect(access(root)).rejects.toMatchObject({ code: "ENOENT" });
    await removeOwnedBuiltSessionTemporary(root);
    expect(inspectOwnedBuiltSessionTemporary(root)).toMatchObject({
      removed: true,
    });
    expect(listBuiltSessionTemporaryOccupants(root)).toEqual([]);
  });

  it("refuses unknown, non-temp, and broad paths without deleting", async () => {
    const missing = join(tmpdir(), "m-s-not-owned-missing");
    await expectRefusedCleanup(missing, "not_owned");
    await expectRefusedCleanup(tmpdir(), "broad_path");
    await expectRefusedCleanup("/tmp/m-s-*", "broad_path");
    await expectRefusedCleanup(
      join(process.cwd(), "services/node/dist"),
      "non_temp",
    );
  });

  it("never deletes a pre-existing unowned m-s directory", async () => {
    const preexisting = await mkdtemp(join(tmpdir(), "m-s-"));
    try {
      await expectRefusedCleanup(preexisting, "not_owned");
      await access(preexisting);
    } finally {
      await rm(preexisting, { force: true, recursive: true });
    }
  });

  it("refuses cleanup when a retain is forgotten", async () => {
    const root = await createOwnedBuiltSessionRoot();
    try {
      await retainOwnedBuiltSessionTemporary(root);
      await expectRefusedCleanup(root, "in_use");
      await access(root);
      await releaseOwnedBuiltSessionTemporary(root);
      await removeOwnedBuiltSessionTemporary(root);
      await expect(access(root)).rejects.toMatchObject({ code: "ENOENT" });
    } catch (error) {
      const owned = inspectOwnedBuiltSessionTemporary(root);
      if (owned !== undefined && !owned.removed) {
        await releaseOwnedBuiltSessionTemporary(root).catch(() => {
          return;
        });
        await removeOwnedBuiltSessionTemporary(root).catch(() => {
          return;
        });
      }
      throw error;
    }
  });

  it("tracks children by resolved owned identity and refuses unknown paths", async () => {
    const root = await createOwnedBuiltSessionRoot();
    try {
      const child = spawn(
        process.execPath,
        ["-e", "setInterval(() => {}, 1000);"],
        {
          cwd: root,
          stdio: "ignore",
        },
      );
      children.add(child);
      expect(() => {
        trackOwnedBuiltSessionChild(
          join(tmpdir(), "m-s-untracked-child"),
          child,
        );
      }).toThrow(/not owned/i);
      trackOwnedBuiltSessionChild(join(root, "."), child);
      expect(listBuiltSessionTemporaryOccupants(root).length).toBeGreaterThan(
        0,
      );
      await expectRefusedCleanup(root, "in_use");
      child.kill("SIGKILL");
      await withSessionTestDeadline(
        new Promise<void>((resolve) => {
          child.once("exit", () => {
            resolve();
          });
        }),
        BUILT_SESSION_CLEANUP_DEADLINE_MS,
        "owned temp occupant exit",
      );
      await removeOwnedBuiltSessionTemporary(root);
      await expect(access(root)).rejects.toMatchObject({ code: "ENOENT" });
    } catch (error) {
      const owned = inspectOwnedBuiltSessionTemporary(root);
      if (owned !== undefined && !owned.removed) {
        await rm(root, { force: true, recursive: true }).catch(() => {
          return;
        });
      }
      throw error;
    }
  });

  it("tombstones a successful remove and does not delete a later replacement", async () => {
    const root = await createOwnedBuiltSessionRoot();
    await removeOwnedBuiltSessionTemporary(root);
    await expect(access(root)).rejects.toMatchObject({ code: "ENOENT" });
    await mkdir(root);
    await removeOwnedBuiltSessionTemporary(root);
    await access(root);
    await rm(root, { force: true, recursive: true });
    expect(inspectOwnedBuiltSessionTemporary(root)).toMatchObject({
      removed: true,
    });
  });

  it(
    "auto-creates a short owned session root that can become ready",
    {
      timeout: builtSessionTestBudgetMs({
        cliCalls: 0,
        shutdowns: 1,
        startups: 1,
      }),
    },
    async () => {
      const node = await startBuiltSessionNode();
      try {
        expect(basename(node.root).startsWith("m-s-")).toBe(true);
        expect(inspectOwnedBuiltSessionTemporary(node.root)).toMatchObject({
          kind: "session-root",
          removed: false,
        });
        expect(await shutdownBuiltSessionNode(node)).toBe(0);
      } finally {
        await removeOwnedBuiltSessionTemporary(node.root);
      }
    },
  );

  it(
    "preserves the original start-failure for a long runtime root",
    {
      timeout: builtSessionTestBudgetMs({
        cliCalls: 0,
        shutdowns: 0,
        startups: 1,
      }),
    },
    async () => {
      const root = await createOwnedBuiltSessionRuntime();
      try {
        await expect(startBuiltSessionNode({ root })).rejects.toThrow(
          /path_invalid|too long|exited/i,
        );
        expect(inspectOwnedBuiltSessionTemporary(root)).toMatchObject({
          removed: false,
        });
        await access(root);
      } finally {
        const owned = inspectOwnedBuiltSessionTemporary(root);
        if (owned !== undefined && !owned.removed) {
          await removeOwnedBuiltSessionTemporary(root);
        }
      }
    },
  );

  it("refuses replaced and symlink identities and leaves the replacement", async () => {
    const root = await createOwnedBuiltSessionRoot();
    await rm(root, { force: true, recursive: true });
    await mkdir(root);
    await expectRefusedCleanup(root, "ambiguous");
    await access(root);
    await rm(root, { force: true, recursive: true });

    const original = await createOwnedBuiltSessionRoot();
    await rm(original, { force: true, recursive: true });
    const outside = await mkdtemp(
      join(tmpdir(), "maia-temp-lifecycle-outside-"),
    );
    try {
      await symlink(outside, original);
      await expectRefusedCleanup(original, "ambiguous");
      await access(outside);
    } finally {
      await rm(original, { force: true });
      await rm(outside, { force: true, recursive: true });
    }
  });

  it("keeps a session root across an idle gap and removes binaries only when idle", async () => {
    const root = await createOwnedBuiltSessionRoot();
    const binaries = await createOwnedTurnTestBinariesDirectory();
    await retainOwnedBuiltSessionTemporary(root);
    await expect(
      disposeFinishedOwnedBuiltSessionTemporaries(),
    ).rejects.toBeInstanceOf(BuiltSessionTemporaryLifecycleFailure);
    await access(root);
    await access(binaries);
    await releaseOwnedBuiltSessionTemporary(root);
    await removeOwnedBuiltSessionTemporary(root);
    await expect(access(root)).rejects.toMatchObject({ code: "ENOENT" });
    await access(binaries);
    await disposeFinishedOwnedBuiltSessionTemporaries();
    await expect(access(binaries)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

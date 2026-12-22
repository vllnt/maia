import {
  access,
  chmod,
  link,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rm,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect, Option } from "effect";
import { afterEach, expect, it } from "vitest";

import {
  acquireProcessOwnedLock,
  installPreparedClaim,
  readLockDirectoryGeneration,
  readOwnerMetadata,
  reconcileLockRemoval,
  reconcileOwnerRemoval,
  validateOwnerMetadata,
} from "./instance-lock.js";

const roots = new Set<string>();

afterEach(async () => {
  await Promise.all(
    [...roots].map((root) => rm(root, { force: true, recursive: true })),
  );
  roots.clear();
});

const makeRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), "maia-lock-test-"));
  roots.add(root);
  return root;
};

it("treats an owner removed between enumeration and open as a changing lock", async () => {
  const root = await makeRoot();
  const lockPath = join(root, "instance.lock");
  const entry = "instance_vanished.owner.json";
  await mkdir(lockPath, { mode: 0o700 });
  await writeFile(
    join(lockPath, entry),
    `${JSON.stringify({
      instanceId: "instance_vanished",
      pid: process.pid,
      startedAt: new Date().toISOString(),
    })}\n`,
    { encoding: "utf8", flag: "wx", mode: 0o600 },
  );
  expect(await readdir(lockPath)).toEqual([entry]);
  await unlink(join(lockPath, entry));

  const owner = await Effect.runPromise(readOwnerMetadata(lockPath, entry));

  expect(Option.isNone(owner)).toBe(true);
});

it.runIf(process.platform !== "win32")(
  "treats an opened then unlinked owner as changing without accepting hard links",
  async () => {
    const root = await makeRoot();
    const removedPath = join(root, "removed.owner.json");
    await writeFile(removedPath, "removed\n", {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    const removedHandle = await open(removedPath, "r");
    try {
      await unlink(removedPath);
      const removedMetadata = await removedHandle.stat();
      expect(removedMetadata.nlink).toBe(0);
      expect(validateOwnerMetadata(removedMetadata)).toBe("changing");
    } finally {
      await removedHandle.close();
    }

    const linkedPath = join(root, "linked.owner.json");
    const hardLinkPath = join(root, "hard-link.owner.json");
    await writeFile(linkedPath, "linked\n", {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    await link(linkedPath, hardLinkPath);
    const linkedHandle = await open(linkedPath, "r");
    try {
      const linkedMetadata = await linkedHandle.stat();
      expect(linkedMetadata.nlink).toBe(2);
      expect(() => validateOwnerMetadata(linkedMetadata)).toThrow(
        "The Maia lock owner claim is unsafe.",
      );
    } finally {
      await linkedHandle.close();
    }
  },
);

it.runIf(process.platform !== "win32")(
  "reports a process-owned lock release that cannot be completed safely",
  async () => {
    const root = await makeRoot();
    const lockPath = join(root, "configuration.lock");
    const instanceId = "strict_release";
    const resource = await Effect.runPromise(
      acquireProcessOwnedLock(lockPath, {
        instanceId,
        pid: process.pid,
        startedAt: new Date().toISOString(),
      }),
    );
    await chmod(lockPath, 0o500);

    await expect(Effect.runPromise(resource.release)).rejects.toMatchObject({
      code: "internal_error",
    });
    await chmod(lockPath, 0o700);
  },
);

it("reconciles removal errors only after the real filesystem postcondition", async () => {
  const root = await makeRoot();
  const lockPath = join(root, "instance.lock");
  const instanceId = "instance_reconciled";
  const ownerEntry = `${String(process.pid)}-${instanceId}.owner.json`;
  const ownerPath = join(lockPath, ownerEntry);
  await mkdir(lockPath, { mode: 0o700 });
  await writeFile(ownerPath, "owner\n", {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });
  const generation = await readLockDirectoryGeneration(lockPath);
  expect(generation).toBeDefined();
  if (generation === undefined) throw new Error("The lock is missing.");
  const operationError = Object.assign(new Error("injected removal failure"), {
    code: "EPERM",
  });

  await unlink(ownerPath);
  await expect(
    reconcileOwnerRemoval(lockPath, {
      expectedGeneration: generation,
      operationError,
      ownerEntry,
    }),
  ).resolves.toBeUndefined();

  await writeFile(ownerPath, "owner\n", {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });
  await expect(
    reconcileOwnerRemoval(lockPath, {
      expectedGeneration: generation,
      operationError,
      ownerEntry,
    }),
  ).rejects.toBe(operationError);

  await unlink(ownerPath);
  await rmdir(lockPath);
  await expect(
    reconcileLockRemoval(lockPath, generation, operationError),
  ).resolves.toBeUndefined();

  await mkdir(lockPath, { mode: 0o700 });
  const currentGeneration = await readLockDirectoryGeneration(lockPath);
  expect(currentGeneration).toBeDefined();
  if (currentGeneration === undefined) throw new Error("The lock is missing.");
  const absentReceipt = Object.assign(new Error("injected absent receipt"), {
    code: "ENOENT",
  });
  await expect(
    reconcileLockRemoval(lockPath, currentGeneration, absentReceipt),
  ).resolves.toBeUndefined();
  await expect(access(lockPath)).resolves.toBeUndefined();
  await expect(
    reconcileLockRemoval(lockPath, currentGeneration, operationError),
  ).rejects.toBe(operationError);
});

it("recovers a truncated installed receipt from its filename identity", async () => {
  const root = await makeRoot();
  const lockPath = join(root, "instance.lock");
  const stalePid = 2_147_483_647;
  const staleEntry = `${String(stalePid)}-instance_truncated.owner.json`;
  await mkdir(lockPath, { mode: 0o700 });
  await writeFile(join(lockPath, staleEntry), "{", {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });

  const resource = await Effect.runPromise(
    acquireProcessOwnedLock(lockPath, {
      instanceId: "instance_recovered",
      pid: process.pid,
      startedAt: new Date().toISOString(),
    }),
  );
  const entries = await readdir(lockPath);
  expect(entries).toEqual([
    `${String(process.pid)}-instance_recovered.owner.json`,
  ]);
  await Effect.runPromise(resource.release);
});

it("preserves a truncated receipt whose canonical PID is live", async () => {
  const root = await makeRoot();
  const lockPath = join(root, "instance.lock");
  const ownerEntry = `${String(process.pid)}-instance_live.owner.json`;
  const ownerPath = join(lockPath, ownerEntry);
  await mkdir(lockPath, { mode: 0o700 });
  await writeFile(ownerPath, "{", {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });

  await expect(
    Effect.runPromise(
      acquireProcessOwnedLock(lockPath, {
        instanceId: "instance_contender",
        pid: process.pid,
        startedAt: new Date().toISOString(),
      }),
    ),
  ).rejects.toMatchObject({ code: "already_running" });
  await expect(access(ownerPath)).resolves.toBeUndefined();
});

it("rejects a valid receipt that mismatches its installed filename", async () => {
  const root = await makeRoot();
  const lockPath = join(root, "instance.lock");
  const ownerPath = join(lockPath, "2147483647-instance_named.owner.json");
  await mkdir(lockPath, { mode: 0o700 });
  await writeFile(
    ownerPath,
    `${JSON.stringify({
      instanceId: "instance_body",
      pid: 2_147_483_647,
      startedAt: new Date().toISOString(),
    })}\n`,
    { encoding: "utf8", flag: "wx", mode: 0o600 },
  );

  await expect(
    Effect.runPromise(
      acquireProcessOwnedLock(lockPath, {
        instanceId: "instance_contender",
        pid: process.pid,
        startedAt: new Date().toISOString(),
      }),
    ),
  ).rejects.toMatchObject({ code: "path_invalid" });
  await expect(access(ownerPath)).resolves.toBeUndefined();
});

it("rejects a noncanonical PID spelling in an installed filename", async () => {
  const root = await makeRoot();
  const lockPath = join(root, "instance.lock");
  const ownerPath = join(lockPath, "1e3-instance_noncanonical.owner.json");
  await mkdir(lockPath, { mode: 0o700 });
  await writeFile(ownerPath, "{", {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });

  await expect(
    Effect.runPromise(
      acquireProcessOwnedLock(lockPath, {
        instanceId: "instance_contender",
        pid: process.pid,
        startedAt: new Date().toISOString(),
      }),
    ),
  ).rejects.toMatchObject({ code: "path_invalid" });
  await expect(access(ownerPath)).resolves.toBeUndefined();
});

it.runIf(process.platform !== "win32")(
  "treats the platform EINVAL rename race as contention",
  async () => {
    const root = await makeRoot();
    const preparedPath = join(root, "prepared");
    await mkdir(preparedPath);

    await expect(
      installPreparedClaim(preparedPath, join(preparedPath, "child")),
    ).resolves.toBe(false);
  },
);

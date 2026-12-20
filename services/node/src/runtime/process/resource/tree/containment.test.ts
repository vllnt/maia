import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  checkProcessTreeContainment,
  decodeProcessTreeContainment,
  linuxCgroupParentFromMembership,
  linuxProcessGroupContainment,
  makeProcessTreeContainmentChecker,
} from "./containment.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

const cgroupRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), "maia-containment-"));
  roots.push(root);
  return root;
};

const tree = async (
  root: string,
  name: string,
  events?: string,
): Promise<void> => {
  const directory = join(root, "user.slice", "maia.service", name);
  await mkdir(directory, { recursive: true });
  if (events !== undefined)
    await writeFile(join(directory, "cgroup.events"), events);
};

const checkLinux = (root: string) =>
  Effect.runPromise(
    makeProcessTreeContainmentChecker({ cgroupRoot: root })({
      kind: "linux_cgroup_parent",
      path: "/user.slice/maia.service",
    }),
  );

describe("process tree containment records", () => {
  it("decodes only exact darwin and linux records", () => {
    expect(
      decodeProcessTreeContainment(
        '{"kind":"darwin_process_group","processGroupId":4242}',
      ),
    ).toEqual({ kind: "darwin_process_group", processGroupId: 4242 });
    expect(
      decodeProcessTreeContainment(
        '{"kind":"linux_cgroup_parent","path":"/user.slice/maia.service"}',
      ),
    ).toEqual({
      kind: "linux_cgroup_parent",
      path: "/user.slice/maia.service",
    });
    expect(decodeProcessTreeContainment('{"kind":"windows_job"}')).toEqual({
      kind: "windows_job",
    });
    const group = {
      bootId: "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0",
      kind: "linux_process_group",
      processGroupId: 4242,
      startTicks: 123_456,
    };
    expect(decodeProcessTreeContainment(JSON.stringify(group))).toEqual(group);
    const escaped = {
      kind: "linux_cgroup_parent",
      path: `/${"\\".repeat(2047)}`,
    };
    // Every byte escaped still fits the 4,352-byte column of migration 57.
    expect(JSON.stringify(escaped).length).toBeLessThanOrEqual(4352);
    expect(decodeProcessTreeContainment(JSON.stringify(escaped))).toEqual(
      escaped,
    );
    const invalid = [
      "",
      "null",
      '"darwin_process_group"',
      '{"kind":"darwin_process_group","processGroupId":1}',
      '{"kind":"darwin_process_group","processGroupId":-42}',
      '{"kind":"darwin_process_group","processGroupId":42.5}',
      '{"extra":true,"kind":"darwin_process_group","processGroupId":42}',
      '{"kind":"linux_cgroup_parent","path":"/"}',
      '{"kind":"linux_cgroup_parent","path":"relative/path"}',
      '{"kind":"linux_cgroup_parent","path":"/user.slice/../escape"}',
      '{"kind":"linux_cgroup_parent","path":"/user.slice//double"}',
      '{"handle":4,"kind":"windows_job"}',
      '{"kind":"linux_cgroup_parent","path":"/user.slice/a b"}',
      '{"kind":"linux_cgroup_parent","path":"/user.slice/a\\"b"}',
      `{"kind":"linux_cgroup_parent","path":"/${"a".repeat(2048)}"}`,
      JSON.stringify({ ...group, bootId: "not-a-boot" }),
      JSON.stringify({ ...group, processGroupId: 1 }),
      JSON.stringify({ ...group, startTicks: -1 }),
      JSON.stringify({ ...group, startTicks: 1.5 }),
      JSON.stringify({ ...group, extra: true }),
      JSON.stringify({
        bootId: group.bootId,
        kind: group.kind,
        processGroupId: 4242,
      }),
    ];
    expect(invalid.map((json) => decodeProcessTreeContainment(json))).toEqual(
      invalid.map(() => void 0),
    );
  });

  it("finds the cgroup parent the Linux host creates its trees in", () => {
    expect(
      linuxCgroupParentFromMembership(
        "0::/user.slice/user-1000.slice/maia.service/node\n",
      ),
    ).toBe("/user.slice/user-1000.slice/maia.service");
    expect(linuxCgroupParentFromMembership("0::/node\n")).toBeUndefined();
    expect(
      linuxCgroupParentFromMembership("1:name=systemd:/a/b\n0::/a/b\n"),
    ).toBeUndefined();
    expect(linuxCgroupParentFromMembership("0::/a/b")).toBeUndefined();
  });
});

describe("Linux tree cgroup checks", () => {
  it("reads a missing parent as ended on a mounted cgroupfs alone", async () => {
    const root = await cgroupRoot();
    await expect(checkLinux(root)).resolves.toBe("unknown");
    await writeFile(join(root, "cgroup.controllers"), "cpu memory pids\n");
    await expect(checkLinux(root)).resolves.toBe("ended");
  });

  it("reads the trees as ended when every tree is gone or unpopulated", async () => {
    const root = await cgroupRoot();
    await tree(root, "node");
    await tree(root, "maia-tree-0123456789abcdef", "populated 0\nfrozen 0\n");
    await tree(root, "maia-tree-fedcba9876543210");
    await expect(checkLinux(root)).resolves.toBe("ended");
  });

  it("reads a populated tree as alive and an unreadable one as unknown", async () => {
    const root = await cgroupRoot();
    await tree(root, "maia-tree-0123456789abcdef", "populated 0\n");
    await tree(root, "maia-tree-1111111111111111", "frozen 0\n");
    await expect(checkLinux(root)).resolves.toBe("unknown");
    await tree(root, "maia-tree-2222222222222222", "populated 1\nfrozen 0\n");
    await expect(checkLinux(root)).resolves.toBe("alive");
  });
});

describe.skipIf(process.platform === "win32")("process group checks", () => {
  it("reads a live process group as alive and as ended once its last member is gone", async () => {
    const leader = spawn("/bin/sleep", ["30"], {
      detached: true,
      stdio: "ignore",
    });
    const processGroupId = leader.pid;
    if (processGroupId === undefined) throw new Error("sleep did not start");
    const check = () =>
      Effect.runPromise(
        checkProcessTreeContainment({
          kind: "darwin_process_group",
          processGroupId,
        }),
      );
    try {
      await expect(check()).resolves.toBe("alive");
    } finally {
      leader.kill("SIGKILL");
      await once(leader, "exit");
    }
    await expect(check()).resolves.toBe("ended");
  });
});

const checkWindowsJob = (platform: NodeJS.Platform) =>
  Effect.runPromise(
    makeProcessTreeContainmentChecker({ platform })({ kind: "windows_job" }),
  );

describe("Windows job checks", () => {
  it("reads a job as ended on a Windows Node alone", async () => {
    const check = checkWindowsJob;
    await expect(check("win32")).resolves.toBe("ended");
    await expect(check("darwin")).resolves.toBe("unknown");
    await expect(check("linux")).resolves.toBe("unknown");
  });
});

/** A detached shell that leads its own group. */
const groupLeader = (command: string) => {
  const leader = spawn("/bin/sh", ["-c", command], {
    detached: true,
    stdio: "ignore",
  });
  const processGroupId = leader.pid;
  if (processGroupId === undefined) throw new Error("sh did not start");
  return { exited: once(leader, "exit"), processGroupId };
};

/**
 * Starts a group whose leader forks a member, and resolves once the leader
 * says it has: a leader killed before the fork would leave no member.
 */
const groupWithMember = async () => {
  const leader = spawn("/bin/sh", ["-c", "sleep 30 & echo started; wait"], {
    detached: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const processGroupId = leader.pid;
  if (processGroupId === undefined) throw new Error("sh did not start");
  const exited = once(leader, "exit");
  await once(leader.stdout, "data");
  return { exited, processGroupId };
};

/** Kills the group; with no member but the leader, its reaped exit empties it. */
const endGroup = async (leader: ReturnType<typeof groupLeader>) => {
  try {
    process.kill(-leader.processGroupId, "SIGKILL");
  } catch {
    // The group has ended.
  }
  await leader.exited;
};

const recordOf = async (processId: number) => {
  const record = await Effect.runPromise(
    linuxProcessGroupContainment(processId),
  );
  if (record?.kind !== "linux_process_group")
    throw new Error("The group leader was not recorded.");
  return record;
};

/** A /proc stand-in holding a boot ID and, when given, one process's stat line. */
const procRoot = async (
  bootId: string,
  stat?: { readonly pid: number; readonly text: string },
) => {
  const root = await cgroupRoot();
  const random = join(root, "sys", "kernel", "random");
  await mkdir(random, { recursive: true });
  await writeFile(join(random, "boot_id"), `${bootId}\n`);
  if (stat !== undefined) {
    await mkdir(join(root, String(stat.pid)), { recursive: true });
    await writeFile(join(root, String(stat.pid), "stat"), stat.text);
  }
  return root;
};

const checkGroup = (
  record: Parameters<typeof checkProcessTreeContainment>[0],
  root?: string,
) =>
  Effect.runPromise(
    makeProcessTreeContainmentChecker(
      root === undefined ? {} : { procRoot: root },
    )(record),
  );

describe.runIf(process.platform === "linux")(
  "Linux process group checks",
  () => {
    it("records a group leader alone, and reads it alive until its group is gone", async () => {
      const leader = groupLeader("exec sleep 30");
      const record = await recordOf(leader.processGroupId).finally(() =>
        endGroup(leader),
      );
      expect(record.processGroupId).toBe(leader.processGroupId);
      await expect(checkGroup(record)).resolves.toBe("ended");
      const member = spawn("/bin/sleep", ["30"], { stdio: "ignore" });
      try {
        if (member.pid === undefined) throw new Error("sleep did not start");
        await expect(
          Effect.runPromise(linuxProcessGroupContainment(member.pid)),
        ).resolves.toBeUndefined();
      } finally {
        member.kill("SIGKILL");
        await once(member, "exit");
      }
    });

    it("reads a recorded leader that still runs as alive", async () => {
      const leader = groupLeader("exec sleep 30");
      try {
        await expect(
          checkGroup(await recordOf(leader.processGroupId)),
        ).resolves.toBe("alive");
      } finally {
        await endGroup(leader);
      }
    });

    it("reads a reused process ID as ended: another start is another process", async () => {
      const leader = groupLeader("exec sleep 30");
      try {
        const record = await recordOf(leader.processGroupId);
        await expect(
          checkGroup({ ...record, startTicks: record.startTicks + 1 }),
        ).resolves.toBe("ended");
      } finally {
        await endGroup(leader);
      }
    });

    it("keeps a group whose leader ended but whose members live as alive", async () => {
      const leader = await groupWithMember();
      const record = await recordOf(leader.processGroupId);
      try {
        process.kill(leader.processGroupId, "SIGKILL");
        await leader.exited;
        await expect(checkGroup(record)).resolves.toBe("alive");
      } finally {
        await endGroup(leader);
      }
    });

    it("reads another boot as ended and what /proc cannot tell as unknown", async () => {
      const leader = groupLeader("exec sleep 30");
      try {
        const record = await recordOf(leader.processGroupId);
        const otherBoot = await procRoot(
          "00000000-0000-0000-0000-000000000000",
        );
        await expect(checkGroup(record, otherBoot)).resolves.toBe("ended");
        await expect(checkGroup(record, await cgroupRoot())).resolves.toBe(
          "unknown",
        );
        await expect(
          checkGroup(record, await procRoot("not a boot id")),
        ).resolves.toBe("unknown");
        const unreadable = await procRoot(record.bootId, {
          pid: leader.processGroupId,
          text: "unreadable",
        });
        await expect(checkGroup(record, unreadable)).resolves.toBe("unknown");
        const noProc = await cgroupRoot();
        await expect(
          Effect.runPromise(
            linuxProcessGroupContainment(leader.processGroupId, {
              procRoot: noProc,
            }),
          ),
        ).resolves.toBeUndefined();
      } finally {
        await endGroup(leader);
      }
    });
  },
);

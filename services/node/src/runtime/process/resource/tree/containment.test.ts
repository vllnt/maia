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

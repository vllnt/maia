import { it } from "@effect/vitest";
import {
  ByteSize,
  Effect,
  FileSystem,
  Option,
  PlatformError,
  Ref,
} from "effect";
import { describe, expect } from "vitest";

import {
  type CgroupDelegationState,
  delegationParent,
  HELPER_UNIT_SUBGROUP,
  helperUnitCgroupFor,
  makeCgroupDelegation,
  NODE_UNIT_SUBGROUP,
} from "./cgroup-delegation.js";

const USER = 1001;

/** The Node of the defect report: an SSH login session, not a user unit. */
const LOGIN_SESSION = "0::/user.slice/user-1001.slice/session-68.scope\n";

const LOGIN_PARENT = "/sys/fs/cgroup/user.slice/user-1001.slice";

/** A systemd user unit with Delegate=yes and DelegateSubgroup=node. */
const USER_UNIT =
  "0::/user.slice/user-1001.slice/user@1001.service/app.slice/maia-node.service/node\n";

const UNIT_PARENT =
  "/sys/fs/cgroup/user.slice/user-1001.slice/user@1001.service/app.slice/maia-node.service";

type Directory = {
  readonly controllers?: string;
  readonly owner: number;
  readonly processes?: string;
  readonly subtreeControl?: string;
};

type Host = {
  readonly directories: Readonly<Record<string, Directory>>;
  readonly selfCgroup: string;
};

const notFound = (method: string, path: string) =>
  PlatformError.systemError({
    _tag: "NotFound",
    method,
    module: "FileSystem",
    pathOrDescriptor: path,
  });

const directoryInfo = (owner: number): FileSystem.File.Info => ({
  atime: Option.none(),
  birthtime: Option.none(),
  blksize: Option.none(),
  blocks: Option.none(),
  dev: 0n,
  gid: Option.some(owner),
  ino: Option.none(),
  mode: 0o4_0755,
  mtime: Option.none(),
  nlink: Option.none(),
  rdev: Option.none(),
  size: ByteSize.bytes(0),
  type: "Directory",
  uid: Option.some(owner),
});

const FILES = [
  ["cgroup.controllers", "controllers"],
  ["cgroup.procs", "processes"],
  ["cgroup.subtree_control", "subtreeControl"],
] as const;

/** A procfs and cgroupfs that answer what the host declares and fail the rest. */
const hostFileSystem = (host: Ref.Ref<Host>) =>
  FileSystem.layerNoop({
    readFileString: (path) =>
      Ref.get(host).pipe(
        Effect.flatMap(({ directories, selfCgroup }) => {
          if (path === "/proc/self/cgroup") return Effect.succeed(selfCgroup);
          const slash = path.lastIndexOf("/");
          const key = FILES.find(
            ([file]) => file === path.slice(slash + 1),
          )?.[1];
          const text =
            key === undefined
              ? undefined
              : directories[path.slice(0, slash)]?.[key];
          return text === undefined
            ? Effect.fail(notFound("readFileString", path))
            : Effect.succeed(text);
        }),
      ),
    stat: (path) =>
      Ref.get(host).pipe(
        Effect.flatMap(({ directories }) => {
          const directory = directories[path];
          return directory === undefined
            ? Effect.fail(notFound("stat", path))
            : Effect.succeed(directoryInfo(directory.owner));
        }),
      ),
  });

const delegated: Directory = {
  controllers: "cpuset cpu io memory pids\n",
  owner: USER,
  processes: "",
  subtreeControl: "cpu memory pids\n",
};

const stateOn = (
  host: Host,
  effectiveUserId?: number,
): Effect.Effect<CgroupDelegationState> =>
  Effect.gen(function* () {
    const hostRef = yield* Ref.make(host);
    const delegation = yield* makeCgroupDelegation(effectiveUserId).pipe(
      Effect.provide(hostFileSystem(hostRef)),
    );
    return yield* delegation.state;
  });

describe("delegationParent", () => {
  it("reads the parent of one cgroup v2 line as the helper does", () => {
    expect(delegationParent(USER_UNIT)).toBe(
      UNIT_PARENT.slice("/sys/fs/cgroup".length),
    );
    expect(delegationParent(LOGIN_SESSION)).toBe("/user.slice/user-1001.slice");
    const refused = [
      "0::/init.scope\n",
      "0::/\n",
      "0::/a/b",
      "1:name=systemd:/a/b\n0::/a/b\n",
      "0::/a/b\n0::/a/c\n",
      "",
    ];
    expect(
      refused.filter((text) => delegationParent(text) !== undefined),
    ).toEqual([]);
  });
});

describe("CgroupDelegation", () => {
  it.effect("reports a login session's root-owned parent as undelegated", () =>
    Effect.gen(function* () {
      expect(
        yield* stateOn(
          {
            directories: { [LOGIN_PARENT]: { ...delegated, owner: 0 } },
            selfCgroup: LOGIN_SESSION,
          },
          USER,
        ),
      ).toBe("cgroup_delegation_unavailable");
    }),
  );

  it.effect("reports a delegated user unit as delegated", () =>
    Effect.gen(function* () {
      expect(
        yield* stateOn(
          {
            directories: { [UNIT_PARENT]: delegated },
            selfCgroup: USER_UNIT,
          },
          USER,
        ),
      ).toBe("delegated");
    }),
  );

  it.effect("requires cpu, memory and pids in the parent", () =>
    Effect.gen(function* () {
      expect(
        yield* stateOn(
          {
            directories: {
              [UNIT_PARENT]: { ...delegated, controllers: "cpu pids\n" },
            },
            selfCgroup: USER_UNIT,
          },
          USER,
        ),
      ).toBe("cgroup_delegation_unavailable");
    }),
  );

  it.effect(
    "accepts controllers the helper can still enable, never in a parent holding processes",
    () =>
      Effect.gen(function* () {
        const notEnabled = { ...delegated, subtreeControl: "pids\n" };
        expect(
          yield* stateOn(
            {
              directories: { [UNIT_PARENT]: notEnabled },
              selfCgroup: USER_UNIT,
            },
            USER,
          ),
        ).toBe("delegated");
        expect(
          yield* stateOn(
            {
              directories: {
                [UNIT_PARENT]: { ...notEnabled, processes: "4186147\n" },
              },
              selfCgroup: USER_UNIT,
            },
            USER,
          ),
        ).toBe("cgroup_delegation_unavailable");
      }),
  );

  it.effect(
    "fails closed on unreadable facts, another user and a missing user id",
    () =>
      Effect.gen(function* () {
        const unit = {
          directories: { [UNIT_PARENT]: delegated },
          selfCgroup: USER_UNIT,
        };
        const states = [
          yield* stateOn({ ...unit, directories: {} }, USER),
          yield* stateOn(
            {
              directories: {
                [UNIT_PARENT]: {
                  owner: USER,
                  subtreeControl: "cpu memory pids",
                },
              },
              selfCgroup: USER_UNIT,
            },
            USER,
          ),
          yield* stateOn(unit, USER + 1),
          // No effective user id, as on a platform without one.
          yield* stateOn(unit),
          yield* stateOn({ ...unit, selfCgroup: "0::/init.scope\n" }, USER),
        ];
        expect(states).toEqual(
          states.map(() => "cgroup_delegation_unavailable"),
        );
        expect(states).toHaveLength(5);
      }),
  );

  it.effect("reads the host again on every call", () =>
    Effect.gen(function* () {
      const host = yield* Ref.make<Host>({
        directories: { [LOGIN_PARENT]: { ...delegated, owner: 0 } },
        selfCgroup: LOGIN_SESSION,
      });
      const delegation = yield* makeCgroupDelegation(USER).pipe(
        Effect.provide(hostFileSystem(host)),
      );
      const before = yield* delegation.state;
      yield* Ref.set(host, {
        directories: { [UNIT_PARENT]: delegated },
        selfCgroup: USER_UNIT,
      });
      expect([before, yield* delegation.state]).toEqual([
        "cgroup_delegation_unavailable",
        "delegated",
      ]);
    }),
  );
});

const SLICE = "/user.slice/user-1001.slice/user@1001.service/app.slice";

/** The Node of an installed profile: the unit's cgroup, then its `node` subgroup. */
const INSTALLED_NODE = `0::${SLICE}/maia-node-main.service/node\n`;

const HELPER_UNIT = `${SLICE}/maia-helpers-main.service`;

describe("helperUnitCgroupFor", () => {
  it("names the helper unit beside the Node unit of one profile, in the same slice", () => {
    expect(helperUnitCgroupFor(INSTALLED_NODE)).toBe(HELPER_UNIT);
    expect(
      helperUnitCgroupFor(
        `0::${SLICE}/maia-node-dev.s10_a-1.service/${NODE_UNIT_SUBGROUP}\n`,
      ),
    ).toBe(`${SLICE}/maia-helpers-dev.s10_a-1.service`);
    expect(HELPER_UNIT_SUBGROUP).toBe("holder");
  });

  it("names nothing for a Node that is not under the two-unit layout", () => {
    const refused = [
      "0::/user.slice/user-1001.slice/session-68.scope\n",
      `0::${SLICE}/maia-main.service/node\n`,
      `0::${SLICE}/maia-node-main.service\n`,
      `0::${SLICE}/maia-node-main.service/driver\n`,
      `0::${SLICE}/maia-helpers-main.service/holder\n`,
      `0::${SLICE}/maia-node-.service/node\n`,
      `0::${SLICE}/maia-node-${"a".repeat(65)}.service/node\n`,
      "0::/maia-node-main.service/node\n",
      "0::/../../maia-node-main.service/node\n",
      `0::${SLICE}/maia-node-main.service/node\n0::/other\n`,
      `0::${SLICE}/maia-node-main.service/node`,
      "",
    ];
    expect(
      refused.filter((text) => helperUnitCgroupFor(text) !== undefined),
    ).toEqual([]);
  });
});

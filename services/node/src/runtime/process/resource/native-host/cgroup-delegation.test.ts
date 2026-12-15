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
  HelperPlacement,
  type HelperPlacementState,
  helperUnitCgroupFor,
  joinHelperCgroup,
  makeCgroupDelegation,
  makeHelperPlacement,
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

const ROOT = "/sys/fs/cgroup";
const SLICE = "/user.slice/user-1001.slice/user@1001.service/app.slice";
/** The Node of an installed profile: the unit's cgroup, then its `node` subgroup. */
const INSTALLED_NODE = `0::${SLICE}/maia-node-main.service/node\n`;
const HELPER_UNIT = `${SLICE}/maia-helpers-main.service`;
const HOLDER = `${HELPER_UNIT}/holder`;
const HELPER_PID = 4242;

type PlacementHost = {
  /** The cgroup directories that exist, by path under the root. */
  readonly directories: Readonly<Record<string, Directory>>;
  /** Where each process sits, as `/proc/<pid>/cgroup` shows it. */
  readonly membership: Readonly<Record<number, string>>;
  /** Whether `/proc` hides other processes' entries, as `hidepid` does for a helper that is not dumpable. */
  readonly procHidden?: boolean;
  readonly selfCgroup: string;
  /** The `cgroup.procs` files this user may write. */
  readonly writable: readonly string[];
};

const failure = (
  _tag: "NotFound" | "PermissionDenied",
  method: string,
  path: string,
) =>
  PlatformError.systemError({
    _tag,
    method,
    module: "FileSystem",
    pathOrDescriptor: path,
  });

const installed: PlacementHost = {
  directories: { [HELPER_UNIT]: delegated },
  membership: {},
  selfCgroup: INSTALLED_NODE,
  writable: [`${HOLDER}/cgroup.procs`, `${SLICE}/cgroup.procs`],
};

/** A procfs and cgroupfs that answer what the host declares and refuse the rest. */
const placementFileSystem = (
  host: Ref.Ref<PlacementHost>,
  writes: string[] = [],
) =>
  FileSystem.layerNoop({
    access: (path) =>
      Ref.get(host).pipe(
        Effect.flatMap(({ writable }) =>
          writable.some((file) => `${ROOT}${file}` === path)
            ? Effect.void
            : Effect.fail(failure("PermissionDenied", "access", path)),
        ),
      ),
    exists: (path) =>
      Ref.get(host).pipe(
        Effect.map(
          ({ directories }) =>
            directories[path.slice(ROOT.length)] !== undefined,
        ),
      ),
    readFileString: (path) =>
      Ref.get(host).pipe(
        Effect.flatMap(
          ({ directories, membership, procHidden, selfCgroup }) => {
            if (path === "/proc/self/cgroup") return Effect.succeed(selfCgroup);
            const pid = /^\/proc\/(\d+)\/cgroup$/u.exec(path)?.[1];
            if (pid !== undefined) {
              const text =
                procHidden === true ? undefined : membership[Number(pid)];
              return text === undefined
                ? Effect.fail(failure("NotFound", "readFileString", path))
                : Effect.succeed(text);
            }
            const slash = path.lastIndexOf("/");
            const members = Object.entries(membership)
              .filter(
                ([, text]) => text === `0::${path.slice(ROOT.length, slash)}\n`,
              )
              .map(([member]) => `${member}\n`);
            if (path.endsWith("/cgroup.procs") && members.length > 0) {
              return Effect.succeed(members.join(""));
            }
            const key = FILES.find(
              ([file]) => file === path.slice(slash + 1),
            )?.[1];
            const text =
              key === undefined
                ? undefined
                : directories[path.slice(ROOT.length, slash)]?.[key];
            return text === undefined
              ? Effect.fail(failure("NotFound", "readFileString", path))
              : Effect.succeed(text);
          },
        ),
      ),
    stat: (path) =>
      Ref.get(host).pipe(
        Effect.flatMap(({ directories }) => {
          const directory = directories[path.slice(ROOT.length)];
          return directory === undefined
            ? Effect.fail(failure("NotFound", "stat", path))
            : Effect.succeed(directoryInfo(directory.owner));
        }),
      ),
    writeFileString: (path, data) =>
      Ref.get(host).pipe(
        Effect.flatMap(({ writable }) => {
          if (!writable.some((file) => `${ROOT}${file}` === path)) {
            return Effect.fail(failure("PermissionDenied", "write", path));
          }
          writes.push(`${path} <- ${data}`);
          return Effect.void;
        }),
      ),
  });

const placementFor = (
  host: PlacementHost,
  effectiveUserId: Option.Option<number>,
): Effect.Effect<HelperPlacementState> =>
  Effect.gen(function* () {
    const hostRef = yield* Ref.make(host);
    const placement = yield* makeHelperPlacement(
      Option.getOrUndefined(effectiveUserId),
    ).pipe(Effect.provide(placementFileSystem(hostRef)));
    return yield* placement;
  });

const placementOn = (
  host: PlacementHost,
): Effect.Effect<HelperPlacementState> => placementFor(host, Option.some(USER));

const unavailable = (reason: string) => ({ reason, state: "unavailable" });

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

describe("HelperPlacement", () => {
  it.effect(
    "places a helper in the subgroup of the helper unit of an installed Node",
    () =>
      Effect.gen(function* () {
        expect(yield* placementOn(installed)).toEqual({
          cgroup: HOLDER,
          state: "placed",
        });
      }),
  );

  it.effect(
    "is unavailable outside the two-unit layout, and without a user id",
    () =>
      Effect.gen(function* () {
        const states = [
          yield* placementOn({
            ...installed,
            selfCgroup: "0::/user.slice/user-1001.slice/session-68.scope\n",
          }),
          yield* placementFor(installed, Option.none()),
          yield* placementOn({ ...installed, selfCgroup: "" }),
        ];
        expect(states).toEqual(
          states.map(() => unavailable("not_two_unit_layout")),
        );
        expect(states).toHaveLength(3);
      }),
  );

  it.effect(
    "is unavailable while the helper unit's cgroup does not exist",
    () =>
      Effect.gen(function* () {
        expect(yield* placementOn({ ...installed, directories: {} })).toEqual(
          unavailable("helper_unit_absent"),
        );
      }),
  );

  it.effect(
    "is unavailable when the helper unit is not delegated to this user",
    () =>
      Effect.gen(function* () {
        const states = [
          yield* placementOn({
            ...installed,
            directories: { [HELPER_UNIT]: { ...delegated, owner: 0 } },
          }),
          yield* placementOn({
            ...installed,
            directories: {
              [HELPER_UNIT]: { ...delegated, controllers: "cpu pids\n" },
            },
          }),
          yield* placementOn({
            ...installed,
            directories: {
              [HELPER_UNIT]: {
                ...delegated,
                processes: "4186147\n",
                subtreeControl: "pids\n",
              },
            },
          }),
          yield* placementOn({
            ...installed,
            directories: { [HELPER_UNIT]: { owner: USER } },
          }),
          yield* placementOn({
            ...installed,
            writable: [`${SLICE}/cgroup.procs`],
          }),
          yield* placementOn({
            ...installed,
            writable: [`${HOLDER}/cgroup.procs`],
          }),
          yield* placementOn({ ...installed, writable: [] }),
        ];
        expect(states).toEqual(
          states.map(() => unavailable("helper_unit_not_delegated")),
        );
        expect(states).toHaveLength(7);
      }),
  );

  it.effect("reads the host again on every call", () =>
    Effect.gen(function* () {
      const host = yield* Ref.make<PlacementHost>({
        ...installed,
        directories: {},
      });
      const placement = yield* makeHelperPlacement(USER).pipe(
        Effect.provide(placementFileSystem(host)),
      );
      const before = yield* placement;
      yield* Ref.set(host, installed);
      expect([before, yield* placement]).toEqual([
        unavailable("helper_unit_absent"),
        { cgroup: HOLDER, state: "placed" },
      ]);
    }),
  );

  it.effect("reads as unavailable where nothing provides it", () =>
    Effect.gen(function* () {
      const placement = yield* HelperPlacement;
      expect(yield* placement).toEqual(unavailable("not_two_unit_layout"));
    }),
  );
});

describe("joinHelperCgroup", () => {
  const joined: PlacementHost = {
    ...installed,
    membership: { [HELPER_PID]: `0::${HOLDER}\n` },
  };

  const joinOn = (host: PlacementHost, processId: number | undefined) =>
    Effect.gen(function* () {
      const writes: string[] = [];
      const hostRef = yield* Ref.make(host);
      const error = yield* joinHelperCgroup(processId, HOLDER).pipe(
        Effect.provide(placementFileSystem(hostRef, writes)),
        Effect.flip,
        Effect.map((failed) => failed.code),
        Effect.orElseSucceed(() => "none"),
      );
      return { error, writes };
    });

  it.effect(
    "writes the helper's pid to the subgroup and reads its membership back",
    () =>
      Effect.gen(function* () {
        expect(yield* joinOn(joined, HELPER_PID)).toEqual({
          error: "none",
          writes: [`${ROOT}${HOLDER}/cgroup.procs <- ${String(HELPER_PID)}\n`],
        });
      }),
  );

  it.effect(
    "finds the helper in the subgroup on a host whose /proc hides it (hidepid)",
    () =>
      Effect.gen(function* () {
        expect(
          yield* joinOn({ ...joined, procHidden: true }, HELPER_PID),
        ).toEqual({
          error: "none",
          writes: [`${ROOT}${HOLDER}/cgroup.procs <- ${String(HELPER_PID)}\n`],
        });
      }),
  );

  it.effect("fails the launch when the kernel refuses the move", () =>
    Effect.gen(function* () {
      expect(yield* joinOn({ ...joined, writable: [] }, HELPER_PID)).toEqual({
        error: "transport_failed",
        writes: [],
      });
    }),
  );

  it.effect("fails the launch when the helper is not where it was moved", () =>
    Effect.gen(function* () {
      const elsewhere = {
        ...joined,
        membership: {
          [HELPER_PID]: `0::${SLICE}/maia-node-main.service/node\n`,
        },
      };
      expect((yield* joinOn(elsewhere, HELPER_PID)).error).toBe(
        "transport_failed",
      );
      expect(
        (yield* joinOn({ ...joined, membership: {} }, HELPER_PID)).error,
      ).toBe("transport_failed");
    }),
  );

  it.effect(
    "writes nothing for a process id that is not a positive integer",
    () =>
      Effect.gen(function* () {
        const ids: readonly (number | undefined)[] = [undefined, 0, -1, 1.5];
        const outcomes = yield* Effect.forEach(ids, (id) => joinOn(joined, id));
        expect(outcomes).toEqual(
          outcomes.map(() => ({ error: "transport_failed", writes: [] })),
        );
        expect(outcomes).toHaveLength(4);
      }),
  );
});

import { it } from "@effect/vitest";
import { Effect, Ref } from "effect";
import { describe, expect } from "vitest";

import {
  delegated,
  type Host,
  hostFileSystem,
  LOGIN_PARENT,
  LOGIN_SESSION,
  UNIT_PARENT,
  USER,
  USER_UNIT,
} from "../testing/cgroup-host.js";

import {
  type CgroupDelegationState,
  delegationParent,
  makeCgroupDelegation,
} from "./cgroup-delegation.js";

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

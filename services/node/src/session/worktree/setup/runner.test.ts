import {
  chmod,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { EXECUTOR_HOST_ERROR_CODES } from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import type { UserNamespaceSources } from "../../../harness/sandbox-host/index.js";
import { bubblewrapContainment } from "../index.js";
import { launch, pathFolder, standIn } from "../testing/setup-fixture.js";

const fileSystem = Effect.runSync(
  FileSystem.FileSystem.pipe(Effect.provide(NodeFileSystem.layer)),
);

/** A sysctl file and a profiles folder, as the kernel shows them. */
const kernelWith = (restrict: string, profiles: readonly string[]) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const folder = await mkdtemp(join(tmpdir(), "maia-userns-"));
      await writeFile(join(folder, "restrict"), restrict);
      await Promise.all(
        profiles.map((name) =>
          mkdir(join(folder, "profiles", name), { recursive: true }),
        ),
      );
      await mkdir(join(folder, "profiles"), { recursive: true });
      return {
        folder,
        sources: {
          profiles: join(folder, "profiles"),
          restrictSysctl: join(folder, "restrict"),
        },
      };
    }),
    ({ folder }) =>
      Effect.promise(() => rm(folder, { force: true, recursive: true })),
  );

it.effect(
  "refuses to run the command where no bubblewrap is at its path, or a link stands there",
  () =>
    Effect.gen(function* () {
      const folder = yield* pathFolder(false);
      const linked = yield* pathFolder(true);
      yield* Effect.promise(() =>
        symlink(join(linked, "bwrap"), join(folder, "linked-bwrap")),
      );

      const refused = yield* Effect.forEach(["bwrap", "linked-bwrap"], (name) =>
        Effect.flip(
          bubblewrapContainment({
            ...standIn(join(folder, name)),
            fileSystem,
            hidden: [],
          })(launch),
        ),
      );

      expect(refused.map(({ code }) => code)).toEqual([
        EXECUTOR_HOST_ERROR_CODES.bubblewrap,
        EXECUTOR_HOST_ERROR_CODES.bubblewrap,
      ]);
      expect(refused[0]?.message).toContain(join(folder, "bwrap"));
      expect(refused[0]?.message).toContain("install the bubblewrap package");
    }),
);

it.effect(
  "refuses a bubblewrap root does not own, or that another user can write, naming the fix",
  () =>
    Effect.gen(function* () {
      const folder = yield* pathFolder(true);
      const bwrapPath = join(folder, "bwrap");

      const notRoot = yield* Effect.flip(
        bubblewrapContainment({
          ...standIn(bwrapPath),
          bwrapOwner: 0,
          fileSystem,
          hidden: [],
        })(launch),
      );
      yield* Effect.promise(() => chmod(bwrapPath, 0o777));
      const writable = yield* Effect.flip(
        bubblewrapContainment({
          ...standIn(bwrapPath),
          fileSystem,
          hidden: [],
        })(launch),
      );

      [notRoot, writable].forEach((refused) => {
        expect(refused.code).toBe(EXECUTOR_HOST_ERROR_CODES.bubblewrap);
        expect(refused.message).toContain(`${bwrapPath} is not owned by root`);
      });
    }),
);

it.effect(
  "refuses where the kernel withholds user namespaces from bubblewrap, naming the sysctl, and runs where a profile grants them",
  () =>
    Effect.gen(function* () {
      const folder = yield* pathFolder(true);
      const restricted = yield* kernelWith("1\n", []);
      const granted = yield* kernelWith("1\n", ["bwrap.1"]);
      const contain = (sources: UserNamespaceSources) =>
        bubblewrapContainment({
          ...standIn(join(folder, "bwrap"), sources),
          fileSystem,
          hidden: [],
        })(launch);

      const refused = yield* Effect.flip(contain(restricted.sources));
      const admitted = yield* contain(granted.sources);

      expect(refused.code).toBe(EXECUTOR_HOST_ERROR_CODES.userNamespaces);
      expect(refused.message).toContain(
        "kernel.apparmor_restrict_unprivileged_userns",
      );
      expect(admitted.executable).toBe(join(folder, "bwrap"));
    }),
);

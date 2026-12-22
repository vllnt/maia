import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it } from "@effect/vitest";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { ANTIGRAVITY_ACP_ENTRY } from "../../executors/antigravity/index.js";

import {
  acpVouchPolicyRevision,
  darwinCodesignRequirement,
  resolveAcpExecutable,
} from "./acp-executable.js";

const makeElf64 = (type: number, machine: number): Buffer => {
  const buf = Buffer.alloc(64);
  buf.write("\u007FELF", 0, "latin1");
  buf[4] = 2; // ELFCLASS64
  buf[5] = 1; // ELFDATA2LSB
  buf[6] = 1; // EV_CURRENT
  buf.writeUInt16LE(type, 16);
  buf.writeUInt16LE(machine, 18);
  return buf;
};

const makeMachO = (): Buffer =>
  Buffer.concat([Buffer.from("cffaedfe", "hex"), Buffer.alloc(60)]);

const withTemporaryRoot = <T>(
  run: (root: string) => Effect.Effect<T, unknown>,
) =>
  Effect.acquireUseRelease(
    Effect.promise(() =>
      mkdtemp(join(tmpdir(), "maia-acp-exec-")).then((directory) =>
        realpath(directory),
      ),
    ),
    run,
    (directory) =>
      Effect.promise(() => rm(directory, { force: true, recursive: true })),
  );

describe("ACP executable provenance and shim refusal (B3)", () => {
  it("binds the vouch policy revision to the entry id, pinned argv, and signing team", () => {
    const revA = acpVouchPolicyRevision(ANTIGRAVITY_ACP_ENTRY);
    const revB = acpVouchPolicyRevision({
      darwinTeamId: ANTIGRAVITY_ACP_ENTRY.darwinTeamId,
      id: EXECUTOR_IDS.antigravity,
      serverArguments: ["acp"],
    });
    const revC = acpVouchPolicyRevision({
      darwinTeamId: "WRONGTEAM1",
      id: EXECUTOR_IDS.antigravity,
      serverArguments: ANTIGRAVITY_ACP_ENTRY.serverArguments,
    });
    expect(revA).toMatch(/^h4-antigravity-vouch-v2:[0-9a-f]{16}$/u);
    expect(revA).not.toBe(revB);
    expect(revA).not.toBe(revC);
    expect(darwinCodesignRequirement("EQHXZ8M8AV")).toBe(
      'anchor apple generic and certificate leaf[subject.OU] = "EQHXZ8M8AV"',
    );
  });

  it.effect("refuses scripts, forwarding shims, and symlinks to scripts", () =>
    withTemporaryRoot((root) =>
      Effect.gen(function* () {
        const bin = join(root, "bin");
        const real = join(root, "real");
        yield* Effect.promise(async () => {
          await mkdir(bin);
          await mkdir(real);
          await writeFile(
            join(bin, "agy"),
            '#!/bin/sh\nexec /bin/true "$@"\n',
            {
              mode: 0o755,
            },
          );
          await writeFile(join(real, "wrapper"), "#!/usr/bin/env node\n", {
            mode: 0o755,
          });
        });
        const direct = yield* Effect.flip(
          resolveAcpExecutable(ANTIGRAVITY_ACP_ENTRY, bin, {
            arch: "x64",
            platform: "linux",
          }),
        );
        expect(direct.code).toBe("configuration_invalid");
        expect(direct.message).toContain("script or forwarding shim");

        const linkBin = join(root, "link-bin");
        yield* Effect.promise(async () => {
          await mkdir(linkBin);
          await symlink(join(real, "wrapper"), join(linkBin, "agy"));
        });
        const viaSymlink = yield* Effect.flip(
          resolveAcpExecutable(ANTIGRAVITY_ACP_ENTRY, linkBin, {
            arch: "x64",
            platform: "linux",
          }),
        );
        expect(viaSymlink.code).toBe("configuration_invalid");
        expect(viaSymlink.message).toContain("script or forwarding shim");
      }),
    ),
  );

  it.effect(
    "resolves canonical real path and validates native ELF headers on Linux",
    () =>
      withTemporaryRoot((root) =>
        Effect.gen(function* () {
          const real = join(root, "real");
          const linkBin = join(root, "link-bin");
          const nativePath = join(real, "agy-native");
          yield* Effect.promise(async () => {
            await mkdir(real);
            await mkdir(linkBin);
            await writeFile(nativePath, makeElf64(3, 62), { mode: 0o755 });
            await symlink(nativePath, join(linkBin, "agy"));
          });
          const resolved = yield* resolveAcpExecutable(
            ANTIGRAVITY_ACP_ENTRY,
            linkBin,
            { arch: "x64", platform: "linux" },
          );
          expect(resolved.path).toBe(nativePath);
          expect(resolved.sizeBytes).toBe("64");

          // Foreign architecture (arm64 ELF on x64 host) fails closed.
          const armBin = join(root, "arm-bin");
          yield* Effect.promise(async () => {
            await mkdir(armBin);
            await writeFile(join(armBin, "agy"), makeElf64(2, 183), {
              mode: 0o755,
            });
          });
          const foreign = yield* Effect.flip(
            resolveAcpExecutable(ANTIGRAVITY_ACP_ENTRY, armBin, {
              arch: "x64",
              platform: "linux",
            }),
          );
          expect(foreign.code).toBe("configuration_invalid");

          // Relocatable object (ET_REL) and Mach-O fail closed on Linux.
          const relocatableBin = join(root, "rel-bin");
          yield* Effect.promise(async () => {
            await mkdir(relocatableBin);
            await writeFile(join(relocatableBin, "agy"), makeElf64(1, 62), {
              mode: 0o755,
            });
          });
          expect(
            (yield* Effect.flip(
              resolveAcpExecutable(ANTIGRAVITY_ACP_ENTRY, relocatableBin, {
                arch: "x64",
                platform: "linux",
              }),
            )).code,
          ).toBe("configuration_invalid");
        }),
      ),
  );

  it.effect(
    "requires native Mach-O plus team-pinned code signature on macOS and refuses ad-hoc, wrong-team, or unqualified binaries",
    () =>
      withTemporaryRoot((root) =>
        Effect.gen(function* () {
          const bin = join(root, "bin");
          const target = join(bin, "agy");
          yield* Effect.promise(async () => {
            await mkdir(bin);
            await writeFile(target, makeMachO(), { mode: 0o755 });
          });
          const seen: { path: string; teamId: string }[] = [];
          const signed = yield* resolveAcpExecutable(
            ANTIGRAVITY_ACP_ENTRY,
            bin,
            {
              arch: "arm64",
              platform: "darwin",
              verifyDarwinSignature: (path, teamId) => {
                seen.push({ path, teamId });
                return Effect.succeed(teamId === "EQHXZ8M8AV");
              },
            },
          );
          expect(signed.path).toBe(target);
          expect(seen).toEqual([{ path: target, teamId: "EQHXZ8M8AV" }]);

          // Ad-hoc or wrong-team signed binary fails closed.
          const adHocOrWrongTeam = yield* Effect.flip(
            resolveAcpExecutable(ANTIGRAVITY_ACP_ENTRY, bin, {
              arch: "arm64",
              platform: "darwin",
              verifyDarwinSignature: () => Effect.succeed(false),
            }),
          );
          expect(adHocOrWrongTeam.code).toBe("configuration_invalid");
          expect(adHocOrWrongTeam.message).toContain("EQHXZ8M8AV");

          // Entry without a pinned macOS signing team fails closed.
          const unpinned = yield* Effect.flip(
            resolveAcpExecutable(
              {
                command: ANTIGRAVITY_ACP_ENTRY.command,
                id: ANTIGRAVITY_ACP_ENTRY.id,
                label: ANTIGRAVITY_ACP_ENTRY.label,
              },
              bin,
              {
                arch: "arm64",
                platform: "darwin",
                verifyDarwinSignature: () => Effect.succeed(true),
              },
            ),
          );
          expect(unpinned.code).toBe("configuration_invalid");
          expect(unpinned.message).toContain("no pinned macOS signing team");

          const unsupported = yield* Effect.flip(
            resolveAcpExecutable(ANTIGRAVITY_ACP_ENTRY, bin, {
              arch: "x64",
              platform: "win32",
            }),
          );
          expect(unsupported.code).toBe("command_not_implemented");
        }),
      ),
  );
});

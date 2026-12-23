import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { fakeAssets, NIGHTLY_1 } from "../../testing/release-fixture.js";

import {
  decodeInstallRecord,
  decodeJournal,
  decodeProject,
  encodeInstallRecord,
  encodeJournal,
  makeInstallRecord,
  parseChecksums,
  sha256Hex,
} from "./records.js";

const sumsOf = (
  version: string,
  edit: (lines: string[]) => string[] = (lines) => lines,
) =>
  edit(
    [...fakeAssets(version)]
      .filter(([name]) => name !== "SHA256SUMS")
      .map(([name, bytes]) => `${sha256Hex(bytes)}  ${name}`),
  ).join("\n") + "\n";

const digest = "a".repeat(64);

describe("install records", () => {
  const record = makeInstallRecord({
    projectSha256: digest,
    tarballs: [{ name: "maiaos-node-0.1.0-canary.2.tgz", sha256: digest }],
    version: "0.1.0-canary.2",
  });

  it.effect("round-trip", () =>
    Effect.gen(function* () {
      expect(yield* decodeInstallRecord(encodeInstallRecord(record))).toEqual(
        record,
      );
      expect(
        yield* decodeJournal(encodeJournal("0.1.0-canary.2")),
      ).toMatchObject({
        version: "0.1.0-canary.2",
      });
    }),
  );

  it.effect(
    "an unknown format is refused by name, before the fields are read",
    () =>
      Effect.gen(function* () {
        const future = JSON.stringify({
          format: "maia.release-install/v2",
          surprise: true,
        });
        const error = yield* Effect.flip(decodeInstallRecord(future));
        expect(error).toMatchObject({ code: "release_refused" });
        expect(error.message).toContain("maia.release-install/v2");
        expect(error.message).toContain("newer maia-node");
        const journal = yield* Effect.flip(
          decodeJournal('{"format":"maia.release-journal/v7"}'),
        );
        expect(journal.message).toContain("maia.release-journal/v7");
      }),
  );

  const malformed = [
    ["not JSON", "{"],
    ["an extra field", JSON.stringify({ ...record, extra: 1 })],
    ["a short digest", JSON.stringify({ ...record, projectSha256: "abc" })],
    ["a missing field", JSON.stringify({ format: record.format })],
  ] as const;
  malformed.forEach(([name, text]) => {
    it.effect(`refuses a record that is ${name}`, () =>
      Effect.gen(function* () {
        expect(yield* Effect.flip(decodeInstallRecord(text))).toMatchObject({
          code: "release_refused",
        });
      }),
    );
  });
});

describe("the release's install project", () => {
  const project = {
    files: { lockfile: "l\n", packageJson: "{}\n", workspace: "w\n" },
    format: "maia.release-project/v1",
    pnpm: "11.20.0",
  };

  it.effect("carries the three pnpm files and the pnpm version verbatim", () =>
    Effect.gen(function* () {
      expect(yield* decodeProject(JSON.stringify(project))).toEqual(project);
    }),
  );

  it.effect("refuses an unknown format by name, before the fields", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        decodeProject('{"format":"maia.release-project/v2","surprise":1}'),
      );
      expect(error).toMatchObject({ code: "release_refused" });
      expect(error.message).toContain("maia.release-project/v2");
    }),
  );

  const malformed = [
    ["a missing file", { ...project, files: { lockfile: "l" } }],
    ["a file the installer does not know", { ...project, extra: "x" }],
    ["a pnpm version that is a range", { ...project, pnpm: "^11.0.0" }],
    ["a pnpm version that is a path", { ...project, pnpm: "../pnpm" }],
  ] as const;
  malformed.forEach(([name, text]) => {
    it.effect(`refuses a project with ${name}`, () =>
      Effect.gen(function* () {
        expect(
          yield* Effect.flip(decodeProject(JSON.stringify(text))),
        ).toMatchObject({ code: "release_refused" });
      }),
    );
  });
});

describe("the release's SHA256SUMS", () => {
  it.effect("lists the install project and one tarball per package", () =>
    Effect.gen(function* () {
      const parsed = yield* parseChecksums(sumsOf(NIGHTLY_1), NIGHTLY_1);
      expect(
        parsed.tarballs.map(({ packageId }) => packageId).toSorted(),
      ).toEqual([
        "@maiaos/agent",
        "@maiaos/cli",
        "@maiaos/client-core",
        "@maiaos/node",
        "@maiaos/protocol",
        "@maiaos/sdk",
      ]);
      expect(parsed.projectSha256).toMatch(/^[0-9a-f]{64}$/u);
    }),
  );

  const wrong: readonly (readonly [string, (lines: string[]) => string[]])[] = [
    [
      "no install project",
      (lines) => lines.filter((line) => !line.includes("maia-install.json")),
    ],
    [
      "a file the build did not make",
      (lines) => [...lines, `${digest}  evil.sh`],
    ],
    ["a name twice", (lines) => [...lines, lines[0] ?? ""]],
    [
      "no node tarball",
      (lines) => lines.filter((line) => !line.includes("maiaos-node-")),
    ],
    [
      "a tarball of another version",
      (lines) => [...lines, `${digest}  maiaos-sdk-0.1.0-canary.9.tgz`],
    ],
    [
      "a path in a name",
      (lines) => [...lines, `${digest}  ../maiaos-sdk-${NIGHTLY_1}.tgz`],
    ],
    ["a malformed line", (lines) => [...lines, "not a checksum line"]],
    ...(
      [
        ["an uppercase package name", "Client-core"],
        ["an empty segment in a package name", "client--core"],
        ["a leading hyphen in a package name", "-client"],
        ["a trailing hyphen in a package name", "client-"],
        ["a dot in a package name", "client.core"],
        ["a digit in a package name", "client2"],
        ["a parent segment in a package name", ".."],
        ["a path in a package name", "client/core"],
        ["no package name", ""],
      ] as const
    ).map(
      ([name, middle]) =>
        [
          name,
          (lines: string[]) => [
            ...lines,
            `${digest}  maiaos-${middle}-${NIGHTLY_1}.tgz`,
          ],
        ] as const,
    ),
  ];
  wrong.forEach(([name, edit]) => {
    it.effect(`refuses a list with ${name}`, () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          parseChecksums(sumsOf(NIGHTLY_1, edit), NIGHTLY_1),
        );
        expect(error).toMatchObject({ code: "release_refused" });
      }),
    );
  });
});

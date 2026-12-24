import { join } from "node:path";

import { it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { describe, expect } from "vitest";

import { platformLayer } from "../../testing/release-fixture.js";

import { runProcess } from "./child-process.js";
import {
  compareVersions,
  decodeSelection,
  encodeSelection,
  installableVersion,
  launcherScript,
  layoutOf,
  POINTER_FORMAT,
  PROGRAMS,
} from "./layout.js";

const refusal = <TSuccess, TError>(effect: Effect.Effect<TSuccess, TError>) =>
  Effect.flip(effect);

const launch = (launcher: string, arguments_: readonly string[]) =>
  runProcess(
    "the launcher",
    ChildProcess.make(launcher, arguments_, {
      env: {
        ["NODE_OPTIONS"]: "--max-old-space-size=1",
        ["NODE_PATH"]: "/tmp/hostile",
        ["PATH"]: "/usr/bin:/bin",
      },
      extendEnv: false,
      stdin: "ignore",
    }),
    "20 seconds",
  );

describe("installable versions", () => {
  [
    "0.1.0-nightly.20261023.1",
    "0.1.0-nightly.20261023.12",
    "0.1.0-canary.2",
    "1.2.3-canary.10",
  ].forEach((version) => {
    it.effect(`accepts ${version}`, () =>
      Effect.gen(function* () {
        expect(yield* installableVersion(version)).toBe(version);
      }),
    );
  });

  const refused = [
    ["stable", "1.0.0"],
    ["next", "0.1.0-rc.1"],
    ["a dist-tag name", "latest"],
    ["a retired canary shape", "0.1.0-canary.abc123.manual.1"],
    ["a path", "../0.1.0-canary.1"],
    ["a padded version", "0.1.0-canary.1 "],
    ["a leading-zero sequence", "0.1.0-canary.01"],
    ["a nightly without a date", "0.1.0-nightly.1"],
  ] as const;
  refused.forEach(([name, version]) => {
    it.effect(`refuses ${name}`, () =>
      Effect.gen(function* () {
        const error = yield* refusal(installableVersion(version));
        expect(error).toMatchObject({
          code: "release_refused",
          retryable: false,
        });
        expect(error.message).toContain("nightly");
      }),
    );
  });

  it.effect("names D-202 when the version is stable", () =>
    Effect.gen(function* () {
      const error = yield* refusal(installableVersion("1.0.0"));
      expect(error.message).toContain("D-202");
    }),
  );

  it.effect(
    "keeps a hostile name out of the message as raw control characters",
    () =>
      Effect.gen(function* () {
        const error = yield* refusal(installableVersion("x\u001B[31m\nboom"));
        expect(error.message).not.toMatch(/\p{Cc}/u);
      }),
  );

  it.effect("orders builds of one channel oldest first", () =>
    Effect.sync(() => {
      const nightly = [
        "0.1.0-nightly.20261023.10",
        "0.1.0-nightly.20261023.2",
        "0.1.0-nightly.20261022.9",
      ];
      expect(nightly.toSorted(compareVersions)).toEqual([
        "0.1.0-nightly.20261022.9",
        "0.1.0-nightly.20261023.2",
        "0.1.0-nightly.20261023.10",
      ]);
      expect(compareVersions("0.1.0-canary.2", "0.1.0-canary.10")).toBeLessThan(
        0,
      );
    }),
  );
});

describe("the selected-version file", () => {
  const selection = {
    current: "0.1.0-nightly.20261023.2",
    interpreter: "/opt/node/bin/node",
    previous: "0.1.0-canary.2",
    profile: "default",
  };

  it.effect("round-trips with and without a previous version", () =>
    Effect.gen(function* () {
      expect(yield* decodeSelection(encodeSelection(selection))).toEqual(
        selection,
      );
      const { previous: _previous, ...first } = selection;
      expect(yield* decodeSelection(encodeSelection(first))).toEqual(first);
    }),
  );

  it.effect("refuses an unknown format and names the fix", () =>
    Effect.gen(function* () {
      const text = encodeSelection(selection).replace(
        POINTER_FORMAT,
        "maia.release-current/v2",
      );
      const error = yield* refusal(decodeSelection(text));
      expect(error).toMatchObject({ code: "release_refused" });
      expect(error.message).toContain("maia.release-current/v2");
      expect(error.message).toContain("newer maia-node");
    }),
  );

  const malformed = [
    ["an extra line", `${encodeSelection(selection)}extra\n`],
    [
      "a relative interpreter",
      encodeSelection({ ...selection, interpreter: "node" }),
    ],
    ["a stable version", encodeSelection({ ...selection, current: "1.0.0" })],
    ["an empty profile", encodeSelection({ ...selection, profile: "" })],
    [
      "a profile with a control character",
      encodeSelection({ ...selection, profile: "de\tfault\r" }),
    ],
    [
      "a file without a profile line",
      `${POINTER_FORMAT}\n${selection.current}\n${selection.interpreter}\n\n`,
    ],
    ["a missing newline", encodeSelection(selection).trimEnd()],
    ["an empty file", ""],
  ] as const;
  malformed.forEach(([name, text]) => {
    it.effect(`refuses ${name}`, () =>
      Effect.gen(function* () {
        expect(yield* refusal(decodeSelection(text))).toMatchObject({
          code: "release_refused",
        });
      }),
    );
  });
});

describe("the launcher", () => {
  const layer = platformLayer;

  const prepare = (pointer: string | undefined) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const root = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "maia-launch-",
      });
      const layout = layoutOf(root);
      const version = "0.1.0-nightly.20261023.2";
      const bundle = join(root, "versions", version, PROGRAMS["maia-node"]);
      yield* fileSystem.makeDirectory(join(bundle, ".."), { recursive: true });
      yield* fileSystem.writeFileString(
        bundle,
        'process.stdout.write(JSON.stringify({ args: process.argv.slice(2), nodeOptions: process.env.NODE_OPTIONS ?? "unset", nodePath: process.env.NODE_PATH ?? "unset", release: Object.keys(process.env).filter((name) => name.startsWith("MAIA_RELEASE")) }) + "\\n");\n',
      );
      if (pointer !== undefined) {
        yield* fileSystem.writeFileString(layout.pointer, pointer);
      }
      const launcher = join(root, "launcher.sh");
      yield* fileSystem.writeFileString(
        launcher,
        launcherScript(layout, "maia-node"),
        { mode: 0o755 },
      );
      return { launcher, root, version };
    });

  it.effect(
    "runs the selected version with a clean environment and the caller's arguments",
    () =>
      Effect.gen(function* () {
        const { launcher } = yield* prepare(
          encodeSelection({
            current: "0.1.0-nightly.20261023.2",
            interpreter: process.execPath,
            profile: "default",
          }),
        );
        const result = yield* launch(launcher, ["state", "check", "--json"]);
        expect(result.exitCode).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual({
          args: ["state", "check", "--json"],
          nodeOptions: "unset",
          nodePath: "unset",
          release: [],
        });
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  const unstartable: readonly (readonly [string, string | undefined])[] = [
    ["no file", undefined],
    [
      "an unknown format",
      "maia.release-current/v9\n0.1.0-canary.1\n/bin/node\n\n",
    ],
    [
      "a path in the version line",
      `${POINTER_FORMAT}\n../../etc\n${process.execPath}\ndefault\n\n`,
    ],
    [
      "an empty version line",
      `${POINTER_FORMAT}\n\n${process.execPath}\ndefault\n\n`,
    ],
  ];
  unstartable.forEach(([name, pointer]) => {
    it.effect(`refuses to start on ${name}`, () =>
      Effect.gen(function* () {
        const { launcher } = yield* prepare(pointer);
        const result = yield* launch(launcher, ["--version"]);
        expect(result.exitCode).toBe(78);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain("maia:");
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );
  });
});

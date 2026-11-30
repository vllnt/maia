import process from "node:process";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Config, Effect, FileSystem, Option, Schema } from "effect";
import { expect } from "vitest";

import {
  PROMPT_MARKER,
  scanFixtureText,
} from "../../../../scripts/harness-fixture-scan.mjs";
import { ECHO_EXECUTOR_ID } from "../../../testing/echo-executor.js";

import {
  FIXTURES_DIRECTORY,
  hostNames,
  type RecordingHost,
  redactLine,
} from "./fixture.js";
import { requireRedacted, writeFixtures } from "./record.js";
import { SCENARIOS } from "./scenarios.js";

// Built at run time, so this file itself holds no token-shaped text.
const token = `ghp_${"a1B2".repeat(9)}`;

const host: RecordingHost = {
  home: "/home/someone",
  hostname: "build-box-7",
  user: "someone",
};

it("redacts every value the recording host holds, so the scan finds none", () => {
  const planted = [
    "/home/someone/project/out.txt",
    "build-box-7",
    "person@corp.test",
    token,
  ];
  const line = JSON.stringify({
    text: `cwd ${planted[0] ?? ""} host ${planted[1] ?? ""} user someone mail ${planted[2] ?? ""} key ${planted[3] ?? ""}`,
  });
  const redacted = redactLine(line, host);
  expect(scanFixtureText("f.jsonl", redacted, hostNames(host))).toEqual([]);
  planted.forEach((value) => {
    expect(redacted).not.toContain(value);
  });
  expect(scanFixtureText("f.jsonl", line, hostNames(host))).not.toEqual([]);
});

it("redacts a whole prompt, whatever it holds", () => {
  const line = JSON.stringify({ text: `echo: ${PROMPT_MARKER}read ${token}` });
  expect(redactLine(line)).toBe('{"text":"echo: <prompt>"}');
});

it.effect(
  "refuses a recording the scan rejects, naming file, line and kind",
  () =>
    Effect.gen(function* () {
      const refusal = yield* Effect.flip(
        requireRedacted("/fixtures", {
          path: "/fixtures/test-echo/simple.jsonl",
          text: `{"ok":1}\n{"key":"${token}"}\n`,
        }),
      );
      expect(refusal.message).toContain(
        "test-echo/simple.jsonl:2: unredacted token",
      );
      expect(refusal.message).not.toContain(token);
    }),
);

it.live(
  "writes every scenario of an executor and refuses one with no scenario to record",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const directory = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "h-",
      });
      const written = yield* writeFixtures(directory, [ECHO_EXECUTOR_ID], {
        host,
      });
      expect(written).toHaveLength(SCENARIOS.length);
      const refusal = yield* Effect.flip(
        writeFixtures(directory, ["unregistered"]),
      );
      expect(refusal.message).toBe(
        "The unregistered executor has no scenario to record on this node.",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
);

it.live("refuses a vendor recording on a host without the vendor CLI", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const directory = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "h-",
    });
    const refusal = yield* Effect.flip(
      writeFixtures(directory, [EXECUTOR_IDS.claudeCode], {
        host,
        vendors: { clis: {}, environment: {} },
      }),
    );
    expect(refusal.message).toBe(
      "The claude-code CLI is not installed on this host, so nothing records it.",
    );
    expect(yield* fileSystem.readDirectory(directory)).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
);

const decodeClis = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Record(
      Schema.String,
      Schema.Struct({ executable: Schema.String, version: Schema.String }),
    ),
  ),
);

/** This process's variables without the recorder's own, which no vendor process gets. */
const vendorEnvironment = () =>
  Object.fromEntries(
    Object.entries(process.env).flatMap(([name, value]) =>
      value === undefined || name.startsWith("MAIA_RECORD_")
        ? []
        : [[name, value]],
    ),
  );

/**
 * The recorder's entry, run by `scripts/record-harness-fixtures.mjs` in a clean
 * home under a neutral hostname with the real names passed in. It writes the
 * committed fixtures; with no `MAIA_RECORD_FIXTURES` it does nothing. A vendor
 * CLI runs in this process's variables, the clean ones, without the recorder's.
 */
it.live(
  "records the executors named in MAIA_RECORD_FIXTURES",
  () =>
    Effect.gen(function* () {
      const ids = yield* Config.String("MAIA_RECORD_FIXTURES").pipe(
        Config.option,
      );
      if (Option.isNone(ids)) return;
      const recording: RecordingHost = {
        home: yield* Config.String("MAIA_RECORD_HOME"),
        hostname: yield* Config.String("MAIA_RECORD_HOSTNAME"),
        user: yield* Config.String("MAIA_RECORD_USER"),
      };
      const clis = yield* Config.String("MAIA_RECORD_CLI").pipe(
        Config.withDefault("{}"),
      );
      yield* writeFixtures(FIXTURES_DIRECTORY, ids.value.split(","), {
        host: recording,
        vendors: { clis: decodeClis(clis), environment: vendorEnvironment() },
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  { timeout: 600_000 },
);

import { homedir, hostname, userInfo } from "node:os";
import { join } from "node:path";
import process from "node:process";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import {
  Cause,
  Config,
  Effect,
  Exit,
  FileSystem,
  Option,
  Schema,
} from "effect";
import { expect } from "vitest";

import {
  PROMPT_MARKER,
  scanFixtureText,
} from "../../../../../scripts/harness-fixture-scan.mjs";
import { ECHO_EXECUTOR_ID } from "../../../../testing/test-echo/index.js";
import { SCENARIOS } from "../../testing/scenarios.js";
import { launchesPath } from "../../testing/tape/index.js";

import {
  FIXTURES_DIRECTORY,
  hostNames,
  readFixture,
  type RecordingHost,
  redactLine,
  replayScenario,
} from "./fixture.js";
import { requireRedacted, writeFixtures, writeLaunches } from "./record.js";
import { VENDOR_EXECUTORS } from "./vendor.js";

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

/** Each file of a folder with its text, by name. */
const folderTexts = (directory: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const names = yield* fileSystem.readDirectory(directory);
    return Object.fromEntries(
      yield* Effect.forEach(names.toSorted(), (name) =>
        Effect.map(
          fileSystem.readFileString(join(directory, name)),
          (text) => [name, text] as const,
        ),
      ),
    );
  });

it.live(
  "takes a changed launch into the launches file alone, and a second refresh changes nothing",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const directory = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "h-",
      });
      const executorId = EXECUTOR_IDS.claudeCode;
      const committed = yield* folderTexts(
        join(FIXTURES_DIRECTORY, executorId),
      );
      yield* fileSystem.copy(
        join(FIXTURES_DIRECTORY, executorId),
        join(directory, executorId),
      );
      /* The launches as they were before the adapter granted its last worker tool. */
      const launches = launchesPath(directory, executorId);
      const granted = yield* fileSystem.readFileString(launches);
      const stale = granted.replaceAll(",mcp__maia_worker__turn_show", "");
      expect(stale).not.toBe(granted);
      yield* fileSystem.writeFileString(launches, stale);
      const simple = SCENARIOS.find(({ name }) => name === "simple");
      if (simple === undefined) return expect.unreachable();
      const replayed = yield* Effect.exit(
        Effect.flatMap(readFixture(directory, executorId, "simple"), (text) =>
          replayScenario(executorId, simple, text),
        ),
      );
      if (Exit.isSuccess(replayed)) return expect.unreachable();
      // The stale launch fails the replay first; the end-of-recording check
      // dies beside it, and Effect then reports both as defects.
      expect(String(Cause.squash(replayed.cause))).toContain(
        "The claude-code simple adapter left its recording at wire line 1",
      );
      yield* writeLaunches(directory, [executorId]);
      expect(yield* folderTexts(join(directory, executorId))).toEqual(
        committed,
      );
      yield* writeLaunches(directory, [executorId]);
      expect(yield* folderTexts(join(directory, executorId))).toEqual(
        committed,
      );
    }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
  { timeout: 300_000 },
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
 * The recorder's entry, run by `scripts/harness/record-harness-fixtures.mjs` in a clean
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

/**
 * The launch refresh's entry, run by `pnpm --filter @maiaos/node
 * fixtures:launches`: it replays every vendor fixture and writes each launch
 * the adapter makes now into the executor's launches file. With no
 * `MAIA_RELAUNCH_FIXTURES` it does nothing.
 */
it.live(
  "refreshes the launches of every vendor executor when MAIA_RELAUNCH_FIXTURES is set",
  () =>
    Effect.gen(function* () {
      const relaunch = yield* Config.String("MAIA_RELAUNCH_FIXTURES").pipe(
        Config.option,
      );
      if (Option.isNone(relaunch)) return;
      yield* writeLaunches(FIXTURES_DIRECTORY, VENDOR_EXECUTORS, {
        home: homedir(),
        hostname: hostname(),
        user: userInfo().username,
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  { timeout: 600_000 },
);

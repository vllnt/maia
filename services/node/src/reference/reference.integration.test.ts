import { fileURLToPath } from "node:url";

import { it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { expect } from "vitest";

import { captureCliOutput } from "../testing/built-cli-output.js";
import {
  interactionTestEnvironment,
  interactionTestPlatform,
  interactionTestProfile,
} from "../testing/built-interaction.js";
import {
  setUpAsPerson,
  startFakeExecutorNode,
} from "../testing/fake-executor-node.js";

const cliBin = fileURLToPath(
  new URL("../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);

type Output = {
  readonly code: number;
  readonly resolved?: readonly Readonly<Record<string, unknown>>[];
  readonly result?: Readonly<Record<string, unknown>>;
  readonly stderr: string;
};

/** The built CLI with `--json`, run in `cwd` against the test Node. */
const cli = (root: string, cwd: string, argv: readonly string[]) =>
  Effect.gen(function* () {
    const handle = yield* ChildProcess.make(
      process.execPath,
      [cliBin, "--profile", interactionTestProfile, ...argv, "--json"],
      {
        cwd,
        env: interactionTestEnvironment(root),
        extendEnv: false,
        forceKillAfter: "1 second",
        stderr: "pipe",
        stdin: "ignore",
        stdout: "pipe",
      },
    );
    const [stdout, stderr, code] = yield* Effect.all(
      [
        captureCliOutput(handle.stdout, "reference CLI stdout"),
        captureCliOutput(handle.stderr, "reference CLI stderr"),
        handle.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    const parsed =
      stdout === ""
        ? {}
        : (JSON.parse(stdout) as {
            readonly resolved?: Output["resolved"];
            readonly result?: { readonly result?: Output["result"] };
          });
    return {
      code: Number(code),
      ...(parsed.resolved === undefined ? {} : { resolved: parsed.resolved }),
      ...(parsed.result?.result === undefined
        ? {}
        : { result: parsed.result.result }),
      stderr,
    } satisfies Output;
  }).pipe(Effect.scoped, Effect.timeout("20 seconds"));

/**
 * A hang guard, not the assertion: the test starts the built Node and runs the
 * built CLI 14 times (each run keeps its own 20 s deadline). That takes about
 * 3 s on an idle machine, 5 to 7 s with other gates on the CPUs and 17 s on a
 * machine four times oversubscribed, so the 60 s guard is over 20 times the
 * idle duration.
 */
const BUILT_CLI_TEST_TIMEOUT_MS = 60_000;

it.live.skipIf(
  process.platform !== "linux" &&
    !(process.platform === "darwin" && process.arch === "arm64"),
)(
  "the built CLI resolves the current folder, names, prefixes and titles through the built Node",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "maia-ref-",
      });
      yield* startFakeExecutorNode(root);
      yield* setUpAsPerson(root);
      const inside = `${root}/repository/docs`;
      yield* fs.makeDirectory(inside);

      const titled = yield* cli(root, inside, [
        "session",
        "create",
        "--executor",
        "codex-cli",
        "--title",
        "Fix the build",
      ]);
      expect([titled.code, titled.result?.title]).toEqual([0, "Fix the build"]);
      expect(titled.resolved).toMatchObject([
        { argument: "--workspace", kind: "workspace", match: "path" },
      ]);
      const sessionId = String(titled.result?.sessionId);

      const tasked = yield* cli(root, inside, [
        "session",
        "create",
        "--executor",
        "codex-cli",
        "--message",
        "Review the docs\nthen report",
      ]);
      expect(tasked.code).toBe(0);
      const listed = yield* cli(root, inside, ["session", "list"]);
      expect(listed.resolved).toMatchObject([
        { argument: "--project", kind: "project", match: "path" },
      ]);
      const titles = (
        (listed.result?.items ?? []) as readonly { readonly title?: string }[]
      ).map((item) => item.title);
      expect(titles.toSorted()).toEqual(["Fix the build", "Review the docs"]);

      const byTitle = yield* cli(root, root, [
        "session",
        "show",
        "Fix the build",
      ]);
      const byPrefix = yield* cli(root, root, [
        "session",
        "show",
        sessionId.slice("session_".length, "session_".length + 6),
      ]);
      const byLowerTitle = yield* cli(root, root, [
        "reference",
        "resolve",
        "session",
        "review the docs",
      ]);
      expect([byTitle.code, byPrefix.code, byLowerTitle.code]).toEqual([
        0, 0, 0,
      ]);
      expect(byTitle.resolved).toMatchObject([
        { argument: "<session-id>", id: sessionId, match: "name" },
      ]);
      expect(byPrefix.resolved).toMatchObject([
        { id: sessionId, match: "prefix" },
      ]);
      expect(byLowerTitle.result).toMatchObject({ outcome: "resolved" });

      const renamed = yield* cli(root, root, [
        "session",
        "rename",
        "Fix the build",
        "--title",
        "Review the docs",
        "--expected-revision",
        "1",
      ]);
      expect([renamed.code, renamed.result?.revision]).toEqual([0, "2"]);
      const ambiguous = yield* cli(root, root, [
        "session",
        "show",
        "Review the docs",
      ]);
      expect(ambiguous.code).toBe(64);
      expect(ambiguous.stderr).toContain("matches 2 Sessions");
      expect(ambiguous.stderr).toContain(sessionId);

      const account = yield* cli(root, root, ["connection", "show", "codex-1"]);
      expect(account.code).toBe(0);
      // Outside the repository the registered Project's selected Workspace applies.
      const outside = yield* cli(root, root, [
        "reference",
        "resolve",
        "project",
      ]);
      const selected = yield* cli(root, root, ["session", "list"]);
      expect([outside.code, outside.result?.match]).toEqual([0, "selection"]);
      expect(selected.resolved).toMatchObject([
        { argument: "--project", match: "selection" },
      ]);
    }).pipe(Effect.provide(interactionTestPlatform)),
  BUILT_CLI_TEST_TIMEOUT_MS,
);

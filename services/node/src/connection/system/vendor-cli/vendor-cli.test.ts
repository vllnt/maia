import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { it } from "@effect/vitest";
import { Duration, Effect, Fiber, FileSystem, Layer, Schedule } from "effect";
import { describe, expect } from "vitest";

import { CODEX_WORKER_PROMPT_ARGUMENTS } from "../../../harness/codex/index.js";
import { passedVariables } from "../../../testing/launcher-environment.js";
import {
  type VendorFakes,
  vendorFakes,
  writeFake,
} from "../../testing/vendor-fakes.js";

import {
  detector,
  nodeEnvironment,
  platform,
  recorded,
} from "./testing/detector.js";
import {
  type DetectOptions,
  makeVendorCliService,
  type VendorCliService,
} from "./vendor-cli.js";

const environmentKeys = (text: string): readonly string[] =>
  text
    .split("\n")
    .filter((line) => line.includes("="))
    .map((line) => line.slice(0, line.indexOf("=")));

describe("the maia a Session runs", () => {
  it.effect(
    "is the first maia on the Node's PATH, ok when it starts and broken when it does not",
    () =>
      Effect.gen(function* () {
        const fakes = yield* vendorFakes;
        const cli = yield* detector(fakes);
        expect(yield* cli.sessionCli()).toEqual({ state: "missing" });
        const maia = join(fakes.bin, "maia");
        yield* Effect.promise(() =>
          writeFile(maia, "#!/bin/sh\necho 0.1.0\n", { mode: 0o755 }),
        );
        expect(yield* cli.sessionCli()).toEqual({ path: maia, state: "ok" });
        yield* Effect.promise(() =>
          writeFile(maia, "#!/bin/sh\nexit 126\n", { mode: 0o755 }),
        );
        expect(yield* cli.sessionCli()).toEqual({
          path: maia,
          state: "broken",
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "is mismatched when its version is not the Node's, or names none",
    () =>
      Effect.gen(function* () {
        const fakes = yield* vendorFakes;
        const cli = yield* detector(fakes);
        const maia = join(fakes.bin, "maia");
        yield* Effect.promise(() =>
          writeFile(maia, "#!/bin/sh\necho 0.0.9\n", { mode: 0o755 }),
        );
        expect(yield* cli.sessionCli()).toEqual({
          nodeVersion: "0.1.0",
          path: maia,
          state: "mismatched",
          version: "0.0.9",
        });
        yield* Effect.promise(() =>
          writeFile(maia, "#!/bin/sh\necho hello\n", { mode: 0o755 }),
        );
        expect(yield* cli.sessionCli()).toEqual({
          nodeVersion: "0.1.0",
          path: maia,
          state: "mismatched",
        });
      }).pipe(Effect.scoped),
  );
});

describe("installed vendor CLI detection", () => {
  it.effect(
    "reports a signed-in Claude Code and Codex with no account identity",
    () =>
      Effect.gen(function* () {
        const fakes = yield* vendorFakes;
        const claudePath = yield* writeFake(fakes, "claude", {
          state: "signed-in",
        });
        yield* writeFake(fakes, "codex", { state: "signed-in" });
        const cli = yield* detector(fakes);
        const claude = yield* cli.detect("claude-code");
        const codex = yield* cli.detect("codex-cli");
        expect(claude).toEqual({
          accountKind: "claude.ai",
          auth: "vendor-login",
          binary: {
            found: true,
            onNodePath: true,
            path: claudePath,
            version: "2.1.287",
          },
        });
        expect(codex).toMatchObject({
          accountKind: "chatgpt",
          auth: "vendor-login",
          binary: { found: true, onNodePath: true, version: "0.160.0" },
        });
        expect(JSON.stringify(claude)).not.toMatch(
          /person@example\.com|org_secret/u,
        );
        expect(
          (yield* recorded(fakes, "claude.arguments"))
            .trim()
            .split("\n")
            .toSorted(),
        ).toEqual(["--version", "auth status --json"]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reads only the version in version-only mode: no auth, config or login probe",
    () =>
      Effect.gen(function* () {
        const fakes = yield* vendorFakes;
        const claudePath = yield* writeFake(fakes, "claude", {
          state: "signed-in",
        });
        yield* writeFake(fakes, "codex", { state: "signed-in" });
        const reads: string[] = [];
        const spy = Layer.effect(
          FileSystem.FileSystem,
          FileSystem.FileSystem.use((real) =>
            Effect.succeed({
              ...real,
              exists: (path: string) => {
                reads.push(path);
                return real.exists(path);
              },
              readFileString: (path: string) => {
                reads.push(path);
                return real.readFileString(path);
              },
              stat: (path: string) => {
                reads.push(path);
                return real.stat(path);
              },
            }),
          ),
        ).pipe(Layer.provide(platform));
        const cli = yield* makeVendorCliService({
          codexWorkerPromptArguments: CODEX_WORKER_PROMPT_ARGUMENTS,
          environment: nodeEnvironment(fakes),
          maiaVersion: "0.1.0",
          systemDirectories: [fakes.system],
        }).pipe(Effect.provide(Layer.mergeAll(platform, spy)));
        const claude = yield* cli.detect("claude-code", { versionOnly: true });
        const codex = yield* cli.detect("codex-cli", { versionOnly: true });
        expect(claude).toEqual({
          auth: "unknown",
          binary: {
            found: true,
            onNodePath: true,
            path: claudePath,
            version: "2.1.287",
          },
        });
        expect(codex.binary).toMatchObject({ found: true, version: "0.160.0" });
        expect(
          (yield* recorded(fakes, "claude.arguments")).trim().split("\n"),
        ).toEqual(["--version"]);
        expect(
          (yield* recorded(fakes, "codex.arguments")).trim().split("\n"),
        ).toEqual(["--version"]);
        expect(reads.filter((path) => path.startsWith(fakes.home))).toEqual([]);
        yield* cli.detect("claude-code");
        expect(reads.some((path) => path.endsWith("settings.json"))).toBe(true);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "runs each CLI with a Session's variables and no vendor root or key",
    () =>
      Effect.gen(function* () {
        const fakes = yield* vendorFakes;
        yield* writeFake(fakes, "claude", { state: "signed-in" });
        yield* writeFake(fakes, "codex", { state: "signed-out" });
        const cli = yield* detector(fakes);
        expect((yield* cli.detect("codex-cli")).auth).toBe("none");
        yield* cli.detect("claude-code");
        const texts = yield* Effect.forEach(
          ["claude.auth.env", "claude.--version.env", "codex.login.env"],
          (file) => recorded(fakes, file),
        );
        expect(texts).toHaveLength(3);
        texts.forEach((text) => {
          // The fakes' shell sets `_` to the command it runs.
          expect(passedVariables(environmentKeys(text), ["_"])).toEqual([
            "HOME",
            "LANG",
            "PATH",
            "USER",
          ]);
          expect(text).toContain(`HOME=${fakes.home}\n`);
          expect(text).toContain(`PATH=${fakes.bin}:/usr/bin:/bin\n`);
          expect(text).not.toMatch(/ambient|CLAUDE_CONFIG_DIR|CODEX_HOME/u);
        });
      }).pipe(Effect.scoped),
  );

  it.effect("reports a missing CLI without running anything", () =>
    Effect.gen(function* () {
      const fakes = yield* vendorFakes;
      const cli = yield* detector(fakes, { path: "/nonexistent-maia-bin" });
      expect(yield* cli.detect("claude-code")).toEqual({
        auth: "unknown",
        binary: { found: false },
      });
      expect(yield* Effect.promise(() => readdir(fakes.records))).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("finds a CLI in ~/.local/bin that the Node's PATH misses", () =>
    Effect.gen(function* () {
      const fakes = yield* vendorFakes;
      const path = yield* writeFake(fakes, "codex", {
        directory: join(fakes.home, ".local", "bin"),
        state: "signed-in",
      });
      const cli = yield* detector(fakes, { path: "/nonexistent-maia-bin" });
      expect((yield* cli.detect("codex-cli")).binary).toEqual({
        found: true,
        onNodePath: false,
        path,
        version: "0.160.0",
      });
    }).pipe(Effect.scoped),
  );

  it.effect(
    "finds a CLI in a system directory that the Node's PATH misses",
    () =>
      Effect.gen(function* () {
        const fakes = yield* vendorFakes;
        const path = yield* writeFake(fakes, "claude", {
          directory: fakes.system,
          state: "signed-in",
        });
        const cli = yield* detector(fakes, { path: "/nonexistent-maia-bin" });
        expect((yield* cli.detect("claude-code")).binary).toEqual({
          found: true,
          onNodePath: false,
          path,
          version: "2.1.287",
        });
      }).pipe(Effect.scoped),
  );

  it.live("bounds a hanging status command and ends its process", () =>
    Effect.gen(function* () {
      const fakes = yield* vendorFakes;
      yield* writeFake(fakes, "claude", { state: "hang" });
      const cli = yield* detector(fakes, { timeout: Duration.millis(400) });
      const claude = yield* cli.detect("claude-code");
      expect(claude).toMatchObject({
        auth: "unknown",
        binary: { found: true, version: "2.1.287" },
      });
      const pid = Number((yield* recorded(fakes, "claude.pid")).trim());
      const alive = () => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      const ended = yield* Effect.sync(alive).pipe(
        Effect.repeat({
          schedule: Schedule.spaced(Duration.millis(50)),
          times: 40,
          until: (running) => !running,
        }),
      );
      expect(ended).toBe(false);
    }).pipe(Effect.scoped),
  );
});

/** One `connection.detect` request: both executors at once, as the handler reads them. */
const request = (cli: VendorCliService, options?: DetectOptions) =>
  Effect.all(
    [cli.detect("claude-code", options), cli.detect("codex-cli", options)],
    { concurrency: 2 },
  );

/** The number of probe runs: the fake `claude` prints its version once per run. */
const probeRuns = (fakes: VendorFakes) =>
  recorded(fakes, "claude.arguments").pipe(
    Effect.map(
      (text) => text.split("\n").filter((line) => line === "--version").length,
    ),
  );

/** Both fakes hang on their status command, so a probe lasts as long as the deadline. */
const hangingFakes = Effect.gen(function* () {
  const fakes = yield* vendorFakes;
  yield* writeFake(fakes, "claude", { state: "hang" });
  yield* writeFake(fakes, "codex", { state: "hang" });
  return fakes;
});

describe("detects that overlap", () => {
  it.live("share one probe run and answer together", () =>
    Effect.gen(function* () {
      const fakes = yield* hangingFakes;
      const cli = yield* detector(fakes, { timeout: Duration.millis(500) });
      const [alone, expected] = yield* Effect.timed(request(cli));
      const [together, answers] = yield* Effect.timed(
        Effect.all([request(cli), request(cli), request(cli)], {
          concurrency: "unbounded",
        }),
      );
      expect(answers).toEqual([expected, expected, expected]);
      expect(yield* probeRuns(fakes)).toBe(2);
      // Three requests that ran one after the other would take three times as long.
      expect(Duration.toMillis(together)).toBeLessThan(
        2 * Duration.toMillis(alone),
      );
    }).pipe(Effect.scoped),
  );

  it.live(
    "keep asking apart when they read another executor or another way",
    () =>
      Effect.gen(function* () {
        const fakes = yield* vendorFakes;
        yield* writeFake(fakes, "claude", { state: "signed-in" });
        yield* writeFake(fakes, "codex", { state: "signed-out" });
        const cli = yield* detector(fakes);
        const [version, full, codex, noPrompt] = yield* Effect.all(
          [
            cli.detect("claude-code", { versionOnly: true }),
            cli.detect("claude-code"),
            cli.detect("codex-cli"),
            cli.detect("codex-cli", { workerPrompt: false }),
          ],
          { concurrency: "unbounded" },
        );
        expect(version.auth).toBe("unknown");
        expect(full.auth).toBe("vendor-login");
        expect(codex.auth).toBe("none");
        expect(codex.workerPrompt).toBeDefined();
        expect(noPrompt.workerPrompt).toBeUndefined();
      }).pipe(Effect.scoped),
  );

  it.live("never serve a result from a probe that already ended", () =>
    Effect.gen(function* () {
      const fakes = yield* vendorFakes;
      yield* writeFake(fakes, "claude", { state: "signed-in" });
      const cli = yield* detector(fakes);
      expect((yield* cli.detect("claude-code")).auth).toBe("vendor-login");
      yield* writeFake(fakes, "claude", { state: "signed-out" });
      expect((yield* cli.detect("claude-code")).auth).toBe("none");
      expect(yield* probeRuns(fakes)).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.live(
    "still answer the others when the call that started the probe stops",
    () =>
      Effect.gen(function* () {
        const fakes = yield* hangingFakes;
        const cli = yield* detector(fakes, { timeout: Duration.millis(500) });
        const starter = yield* Effect.forkChild(request(cli));
        yield* Effect.sleep(Duration.millis(100));
        const waiter = yield* Effect.forkChild(request(cli));
        yield* Effect.sleep(Duration.millis(100));
        yield* Fiber.interrupt(starter);
        const answers = yield* Fiber.join(waiter);
        expect(answers.map((answer) => answer.binary.found)).toEqual([
          true,
          true,
        ]);
        expect(yield* probeRuns(fakes)).toBe(1);
      }).pipe(Effect.scoped),
  );
});

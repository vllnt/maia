import { createHash } from "node:crypto";
import {
  access,
  mkdir,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { it } from "@effect/vitest";
import { Duration, Effect, FileSystem, Layer, Option, Schedule } from "effect";
import { describe, expect } from "vitest";

import {
  CODEX_WORKER_PROMPT_ARGUMENTS,
  isSupportedCodexVersion,
} from "../../../harness/codex/index.js";
import { installDetectFakes } from "../../../testing/detect-fakes.js";
import { FAKE_CODEX_APP_SERVER_SOURCE } from "../../../testing/fake-codex-app-server.js";
import { passedVariables } from "../../../testing/launcher-environment.js";
import {
  type FakePrompt,
  type VendorFakes,
  vendorFakes,
  writeFake,
  writeHomeFile,
} from "../../testing/vendor-fakes.js";

import { makeVendorCliService } from "./vendor-cli.js";

const platform = Layer.mergeAll(
  NodeFileSystem.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);

/** The Node's own environment, with every vendor variable a Session must not see. */
const digestOf = (text: string) =>
  createHash("sha256").update(text).digest("hex");

const nodeEnvironment = (
  fakes: VendorFakes,
  path = `${fakes.bin}:/usr/bin:/bin`,
) => ({
  ["ANTHROPIC_API_KEY"]: "ambient-anthropic-key",
  ["ANTHROPIC_BASE_URL"]: "https://ambient.example",
  ["CLAUDE_CONFIG_DIR"]: "/ambient/claude",
  ["CODEX_HOME"]: "/ambient/codex",
  ["HOME"]: fakes.home,
  ["LANG"]: "en_US.UTF-8",
  ["OPENAI_API_KEY"]: "ambient-openai-key",
  ["PATH"]: path,
  ["USER"]: "person",
});

const detector = (
  fakes: VendorFakes,
  options: { readonly path?: string; readonly timeout?: Duration.Input } = {},
) =>
  makeVendorCliService({
    codexWorkerPromptArguments: CODEX_WORKER_PROMPT_ARGUMENTS,
    environment: nodeEnvironment(fakes, options.path),
    maiaVersion: "0.1.0",
    systemDirectories: [fakes.system],
    ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
  }).pipe(Effect.provide(platform));

const recorded = (fakes: VendorFakes, file: string) =>
  Effect.promise(() => readFile(join(fakes.records, file), "utf8"));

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

  it.effect(
    "reads custom endpoints from config without running their helpers",
    () =>
      Effect.gen(function* () {
        const fakes = yield* vendorFakes;
        yield* writeFake(fakes, "claude", { state: "signed-out" });
        yield* writeFake(fakes, "codex", { state: "signed-out" });
        const marker = join(fakes.records, "helper-ran");
        yield* writeHomeFile(
          fakes,
          [".claude", "settings.json"],
          JSON.stringify({
            apiKeyHelper: `touch ${marker}`,
            env: {
              ["ANTHROPIC_AUTH_TOKEN"]: "settings-token",
              ["ANTHROPIC_BASE_URL"]: "https://proxy.example.test",
            },
          }),
        );
        yield* writeHomeFile(
          fakes,
          [".codex", "config.toml"],
          [
            'model_provider = "proxy"',
            "[model_providers.proxy]",
            'base_url = "https://proxy.example.test/v1"',
            'wire_api = "responses"',
            "[model_providers.proxy.auth]",
            `command = "touch ${marker}"`,
          ].join("\n"),
        );
        const cli = yield* detector(fakes);
        const claude = yield* cli.detect("claude-code");
        const codex = yield* cli.detect("codex-cli");
        [claude, codex].forEach((detected) => {
          expect(detected).toMatchObject({
            auth: "custom-endpoint",
            endpoint: { credential: "helper", host: "proxy.example.test" },
          });
          expect(JSON.stringify(detected)).not.toMatch(/settings-token|touch/u);
        });
        expect(
          yield* Effect.promise(() => readdir(fakes.records)),
        ).not.toContain("helper-ran");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reads a sign-in as unknown when its config names an endpoint Maia cannot read",
    () =>
      Effect.gen(function* () {
        const fakes = yield* vendorFakes;
        yield* writeFake(fakes, "codex", { state: "signed-in" });
        yield* writeHomeFile(
          fakes,
          [".codex", "config.toml"],
          'model_provider = "proxy"\n[model_providers.proxy]\nname = "no base url"\n',
        );
        const codex = yield* (yield* detector(fakes)).detect("codex-cli");
        expect(codex.auth).toBe("unknown");
        expect(codex.endpoint).toBeUndefined();
      }).pipe(Effect.scoped),
  );

  it.effect("hashes the binary a path runs and notices a change", () =>
    Effect.gen(function* () {
      const fakes = yield* vendorFakes;
      const path = yield* writeFake(fakes, "codex", { state: "signed-in" });
      const cli = yield* detector(fakes);
      const first = yield* cli.sha256(path);
      expect(first).toEqual(
        Option.some(
          digestOf(yield* Effect.promise(() => readFile(path, "utf8"))),
        ),
      );
      expect(yield* cli.sha256(path)).toEqual(first);
      yield* writeFake(fakes, "codex", {
        state: "signed-in",
        version: "codex-cli 9.9.9",
      });
      const second = yield* cli.sha256(path);
      expect(second).not.toEqual(first);
      expect(yield* cli.sha256(join(fakes.bin, "absent"))).toEqual(
        Option.none(),
      );
    }).pipe(Effect.scoped),
  );

  it.effect(
    "renders Codex's prompt in temporary homes with and without the worker keys",
    () =>
      Effect.gen(function* () {
        const fakes = yield* vendorFakes;
        yield* writeFake(fakes, "codex", { state: "signed-in" });
        const codex = yield* (yield* detector(fakes)).detect("codex-cli");
        expect(codex.workerPrompt).toBe("ok");
        const renders = (yield* recorded(fakes, "codex.arguments"))
          .trim()
          .split("\n")
          .filter((line) => line.startsWith("debug prompt-input"))
          .toSorted();
        expect(renders).toEqual([
          "debug prompt-input",
          `debug prompt-input ${CODEX_WORKER_PROMPT_ARGUMENTS.join(" ")}`,
        ]);
        const homes = yield* Effect.forEach(["control", "worker"], (home) =>
          Effect.gen(function* () {
            const text = yield* recorded(fakes, `codex.prompt.${home}.env`);
            const variables = new Map(
              text
                .split("\n")
                .filter((line) => line.includes("="))
                .map((line) => [
                  line.slice(0, line.indexOf("=")),
                  line.slice(line.indexOf("=") + 1),
                ]),
            );
            const homePath = variables.get("HOME") ?? "";
            expect(homePath.endsWith(`/${home}`)).toBe(true);
            expect(homePath.startsWith(fakes.home)).toBe(false);
            expect(variables.get("CODEX_HOME")).toBe(join(homePath, ".codex"));
            expect(
              (yield* recorded(fakes, `codex.prompt.${home}.cwd`)).trim(),
            ).toMatch(new RegExp(`/${home}$`, "u"));
            expect(text).not.toMatch(/ambient/u);
            return homePath;
          }),
        );
        const removed = yield* Effect.promise(() =>
          access(dirname(homes[0] ?? "")).then(
            () => false,
            () => true,
          ),
        );
        expect(removed).toBe(true);
        yield* writeFake(fakes, "claude", { state: "signed-in" });
        expect(
          (yield* (yield* detector(fakes)).detect("claude-code")).workerPrompt,
        ).toBeUndefined();
      }).pipe(Effect.scoped),
  );

  it.effect.each<readonly [FakePrompt, string]>([
    ["ignores", "failed"],
    ["rejects", "failed"],
    ["blank", "inconclusive"],
    ["killed", "inconclusive"],
  ])("reads a Codex that %s the worker keys as %s", ([prompt, expected]) =>
    Effect.gen(function* () {
      const fakes = yield* vendorFakes;
      yield* writeFake(fakes, "codex", { prompt, state: "signed-in" });
      const codex = yield* (yield* detector(fakes)).detect("codex-cli");
      expect(codex.workerPrompt).toBe(expected);
    }).pipe(Effect.scoped),
  );

  it.effect("skips the prompt renders when the caller does not read them", () =>
    Effect.gen(function* () {
      const fakes = yield* vendorFakes;
      yield* writeFake(fakes, "codex", { state: "signed-in" });
      const cli = yield* detector(fakes);
      const codex = yield* cli.detect("codex-cli", { workerPrompt: false });
      expect(codex.auth).toBe("vendor-login");
      expect(codex.workerPrompt).toBeUndefined();
      const calls = (yield* recorded(fakes, "codex.arguments")).trim();
      expect(calls).not.toMatch(/prompt-input/u);
      expect((yield* cli.detect("codex-cli")).workerPrompt).toBe("ok");
    }).pipe(Effect.scoped),
  );
});

describe("the version of a CLI at a path", () => {
  it.live(
    "reads what --version prints, and none when it prints none or hangs past the deadline",
    () =>
      Effect.gen(function* () {
        const fakes = yield* vendorFakes;
        const old = join(fakes.bin, "codex-old");
        const hung = join(fakes.bin, "codex-hung");
        const silent = join(fakes.bin, "codex-silent");
        yield* Effect.promise(async () => {
          await writeFile(old, "#!/bin/sh\necho 'codex-cli 0.0.1'\n", {
            mode: 0o755,
          });
          await writeFile(hung, "#!/bin/sh\nexec /bin/sleep 30\n", {
            mode: 0o755,
          });
          await writeFile(silent, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
        });
        const cli = yield* detector(fakes, { timeout: Duration.millis(400) });
        expect(yield* cli.codexVersion(old)).toEqual(Option.some("0.0.1"));
        expect(yield* cli.codexVersion(hung)).toEqual(Option.none());
        expect(yield* cli.codexVersion(silent)).toEqual(Option.none());
      }).pipe(Effect.scoped),
  );

  it.live("runs no symlink, and reads none from it", () =>
    Effect.gen(function* () {
      const fakes = yield* vendorFakes;
      const target = join(fakes.root, "codex-target");
      const marker = join(fakes.root, "codex-ran");
      const link = join(fakes.bin, "codex-link");
      yield* Effect.promise(async () => {
        await writeFile(
          target,
          `#!/bin/sh\ntouch '${marker}'\necho 'codex-cli 0.160.0'\n`,
          { mode: 0o755 },
        );
        await symlink(target, link);
      });
      const cli = yield* detector(fakes);
      expect(yield* cli.codexVersion(target)).toEqual(Option.some("0.160.0"));
      yield* Effect.promise(() => rm(marker));
      expect(yield* cli.codexVersion(link)).toEqual(Option.none());
      const ran = yield* Effect.promise(() =>
        access(marker).then(
          () => true,
          () => false,
        ),
      );
      expect(ran).toBe(false);
    }).pipe(Effect.scoped),
  );
});

/** A Codex whose `--version` prints `output` and exits 0. */
const printing = (fakes: VendorFakes, output: string) =>
  Effect.promise(async () => {
    const path = join(fakes.bin, `codex-${digestOf(output).slice(0, 12)}`);
    await writeFile(path, `#!/bin/sh\nprintf '%s' '${output}'\n`, {
      mode: 0o755,
    });
    return path;
  });

describe("the Codex version a plan reads", () => {
  it.live.each([
    ["codex-cli 0.153.0\n", "supported"],
    ["codex-cli 0.152.9\n", "refused"],
    ["codex-cli 0.153.1-beta.1\n", "supported"],
    ["codex-cli 0.153.0+build.1\n", "supported"],
    ["codex-cli v0.160.0\n", "supported"],
    ["v0.160.0\n", "refused"],
    ["codex-cli 1.garbage\n", "refused"],
    ["codex-cli 127.0.0.1\n", "refused"],
    ["Update available: 0.160.0\ncodex-cli 0.100.0\n", "refused"],
    ["Proxy 127.0.0.1\ncodex-cli 0.160.0\n", "supported"],
  ] as const)("reads %j from codex --version as %s", ([output, verdict]) =>
    Effect.gen(function* () {
      const fakes = yield* vendorFakes;
      const cli = yield* detector(fakes);
      const version = yield* cli.codexVersion(yield* printing(fakes, output));
      expect(
        Option.exists(version, isSupportedCodexVersion)
          ? "supported"
          : "refused",
      ).toBe(verdict);
    }).pipe(Effect.scoped),
  );
});

describe("the fake Codex the Node's tests plan", () => {
  it.live.each([
    { mode: "stream", supported: true, version: "0.153.4" },
    { mode: "old", supported: false, version: "0.147.0" },
  ] as const)(
    "answers --version in $mode mode as a plan reads it",
    ({ mode, supported, version }) =>
      Effect.gen(function* () {
        const fakes = yield* vendorFakes;
        const source = join(fakes.root, "codex.mjs");
        const wrapper = join(fakes.bin, `codex-fake-${mode}`);
        yield* Effect.promise(async () => {
          await writeFile(source, FAKE_CODEX_APP_SERVER_SOURCE);
          await writeFile(
            wrapper,
            `#!/bin/sh\nexec '${process.execPath}' '${source}' '${join(fakes.root, "codex.log")}' ${mode} "$@"\n`,
            { mode: 0o755 },
          );
        });
        const cli = yield* detector(fakes);
        const read = yield* cli.codexVersion(wrapper);
        expect(read).toEqual(Option.some(version));
        expect(Option.exists(read, isSupportedCodexVersion)).toBe(supported);
      }).pipe(Effect.scoped),
  );
});

describe("the harness fakes the built CLI's detect test puts on PATH", () => {
  it.live("read as Codex 2.1.0, as a real Codex prints it", () =>
    Effect.gen(function* () {
      const fakes = yield* vendorFakes;
      const { bin } = yield* Effect.promise(async () => {
        const root = join(fakes.root, "detect");
        await mkdir(root);
        return installDetectFakes(root);
      });
      const cli = yield* detector(fakes);
      expect(yield* cli.codexVersion(join(bin, "codex"))).toEqual(
        Option.some("2.1.0"),
      );
    }).pipe(Effect.scoped),
  );
});

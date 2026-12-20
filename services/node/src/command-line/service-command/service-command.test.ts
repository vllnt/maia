import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { layer } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import { cli, jsonOf } from "../../testing/service-command-cli.js";
import {
  fakeServiceManager,
  SERVICE_LABEL,
  SERVICE_TEMPORARY,
  serviceWorld,
} from "../../testing/user-service.js";

import { SERVICE_USAGE } from "./parse.js";

const DIGEST = "a".repeat(64);

layer(NodeFileSystem.layer)("maia-node service", (it) => {
  it.effect("is part of the help", () =>
    Effect.gen(function* () {
      const made = yield* serviceWorld();
      const help = yield* cli(made, fakeServiceManager(), ["--help"]);
      SERVICE_USAGE.forEach((line) => {
        expect(help.stdout).toContain(line);
      });
      expect(help.stdout).toContain("maia-node service install");
    }),
  );

  it.effect("shows, previews, installs and removes as JSON", () =>
    Effect.gen(function* () {
      const made = yield* serviceWorld();
      const manager = fakeServiceManager();
      const definitionPath = join(
        made.request.userHome,
        "Library/LaunchAgents",
        `${SERVICE_LABEL}.plist`,
      );
      const pinnedPath = expect.stringContaining(
        `${made.request.layout.binDirectory}:${made.toolDirectory}:`,
      );
      const run = (arguments_: readonly string[]) =>
        cli(made, manager, ["service", ...arguments_, "--json"]).pipe(
          Effect.flatMap(({ exitCode, stderr, stdout }) =>
            jsonOf(stdout).pipe(
              Effect.map((output) => ({ exitCode, output, stderr })),
            ),
          ),
        );
      const status = {
        command: "service.show",
        definitionPath,
        descriptor: {
          path: expect.stringMatching(
            new RegExp(
              `^${SERVICE_TEMPORARY}/maia-501/[0-9a-f]{16}/connection\\.json$`,
              "u",
            ),
          ),
          state: "absent",
        },
        executable: join(made.request.layout.binDirectory, "maia-node"),
        installed: false,
        label: SERVICE_LABEL,
        loaded: false,
        logPath: join(
          made.request.userHome,
          "Library/Logs/Maia/node-default.log",
        ),
        profile: "default",
        running: false,
        schema: "maia.user-service/v1",
      };
      expect(yield* run(["show"])).toEqual({
        exitCode: 0,
        output: { ok: true, result: status },
        stderr: "",
      });

      const preview = yield* run(["install"]);
      expect(preview.output).toMatchObject({
        ok: true,
        result: {
          applied: false,
          command: "service.install",
          plan: {
            actions: ["write", "load"],
            definitionPath,
            digest: expect.stringMatching(/^[0-9a-f]{64}$/u),
            executors: [
              { directory: made.toolDirectory, name: "codex" },
              { name: "claude" },
            ],
            label: SERVICE_LABEL,
            operation: "install",
            pinnedPath,
            profile: "default",
            temporaryDirectory: SERVICE_TEMPORARY,
          },
          schema: "maia.user-service/v1",
        },
      });
      expect(manager.writes()).toEqual([]);

      expect((yield* run(["install", "--yes"])).output).toMatchObject({
        result: { applied: true, command: "service.install" },
      });
      expect((yield* run(["show"])).output).toEqual({
        ok: true,
        result: {
          ...status,
          installed: true,
          loaded: true,
          pid: 4242,
          pinnedPath,
          running: true,
        },
      });
      expect((yield* run(["install", "--yes"])).output).toMatchObject({
        result: { applied: false, plan: { actions: [] } },
      });
      expect((yield* run(["remove", "--yes"])).output).toMatchObject({
        result: {
          applied: true,
          command: "service.remove",
          plan: { actions: ["unload", "delete"], operation: "remove" },
        },
      });
      expect((yield* run(["show"])).output).toEqual({
        ok: true,
        result: status,
      });
    }),
  );

  it.effect("exits 69 for a refusal and names its reason", () =>
    Effect.gen(function* () {
      const made = yield* serviceWorld({ platform: "linux" });
      const manager = fakeServiceManager();
      const refused = yield* cli(made, manager, [
        "service",
        "install",
        "--yes",
        "--json",
      ]);
      expect(refused).toMatchObject({ exitCode: 69, stdout: "" });
      expect(yield* jsonOf(refused.stderr)).toEqual({
        error: {
          code: "service_refused",
          message: expect.stringContaining("maia-node remote install --local"),
          reason: "platform_unsupported",
          retryable: false,
        },
        ok: false,
      });
      expect(manager.calls).toEqual([]);
      const plain = yield* cli(made, manager, ["service", "show"]);
      expect(plain.exitCode).toBe(69);
      expect(plain.stderr).toMatch(/^maia-node: /u);
    }),
  );

  it.effect("exits 69 for a digest that is not the plan's", () =>
    Effect.gen(function* () {
      const made = yield* serviceWorld();
      const refused = yield* cli(made, fakeServiceManager(), [
        "service",
        "install",
        "--json",
        "--confirm-digest",
        DIGEST,
      ]);
      expect(refused.exitCode).toBe(69);
      expect(yield* jsonOf(refused.stderr)).toMatchObject({
        error: { code: "service_refused", reason: "plan_changed" },
      });
    }),
  );

  it.effect("exits 70 when the manager refuses the definition", () =>
    Effect.gen(function* () {
      const made = yield* serviceWorld();
      const failed = yield* cli(
        made,
        fakeServiceManager({ refuseLoad: true }),
        ["service", "install", "--yes", "--json"],
      );
      expect(failed).toMatchObject({ exitCode: 70, stdout: "" });
      expect(yield* jsonOf(failed.stderr)).toMatchObject({
        error: { code: "service_failed", reason: "manager_failed" },
        ok: false,
      });
    }),
  );

  it.effect("exits 64 for a bad command line and touches nothing", () =>
    Effect.gen(function* () {
      const made = yield* serviceWorld();
      const manager = fakeServiceManager();
      const fileSystem = yield* FileSystem.FileSystem;
      const bad = yield* cli(made, manager, [
        "service",
        "install",
        "--yes",
        "--dry-run",
        "--json",
      ]);
      expect(bad).toMatchObject({ exitCode: 64, stdout: "" });
      expect(yield* jsonOf(bad.stderr)).toMatchObject({
        error: { code: "invalid_argument" },
        ok: false,
      });
      expect(manager.calls).toEqual([]);
      expect(yield* fileSystem.exists(made.request.userHome)).toBe(false);
    }),
  );
});

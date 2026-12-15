import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { layer } from "@effect/vitest";
import { Effect, FileSystem, Layer, Schema } from "effect";
import { describe, expect, it as test } from "vitest";

import { RemoteCommand } from "../remote/command/index.js";
import {
  fakeServiceManager,
  SERVICE_LABEL,
  SERVICE_TEMPORARY,
  type ServiceWorld,
  serviceWorld,
} from "../testing/user-service.js";

import { runNodeCli } from "./node-cli.js";
import { parseServiceCommandLine, SERVICE_USAGE } from "./service-command.js";

const DIGEST = "a".repeat(64);

describe("parsing service commands", () => {
  test.each([
    [
      "show with the default profile",
      ["service", "show"],
      {
        command: "show",
        confirmation: { kind: "none" },
        json: false,
        profile: "default",
      },
    ],
    [
      "show as JSON for a named profile",
      ["service", "show", "--json", "--profile", "work.v2"],
      {
        command: "show",
        confirmation: { kind: "none" },
        json: true,
        profile: "work.v2",
      },
    ],
    [
      "start as JSON for a named profile",
      ["service", "start", "--profile", "work", "--json"],
      {
        command: "start",
        confirmation: { kind: "none" },
        json: true,
        profile: "work",
      },
    ],
    [
      "install without a confirmation as a preview",
      ["service", "install"],
      {
        command: "install",
        confirmation: { kind: "none" },
        json: false,
        profile: "default",
      },
    ],
    [
      "install --dry-run as a preview",
      ["service", "install", "--dry-run", "--json"],
      {
        command: "install",
        confirmation: { kind: "none" },
        json: true,
        profile: "default",
      },
    ],
    [
      "install --yes",
      ["service", "install", "--profile", "work", "--yes"],
      {
        command: "install",
        confirmation: { kind: "yes" },
        json: false,
        profile: "work",
      },
    ],
    [
      "install --updater",
      ["service", "install", "--updater", "--yes"],
      {
        command: "install",
        confirmation: { kind: "yes" },
        json: false,
        profile: "default",
        updater: true,
      },
    ],
    [
      "remove with a previewed digest",
      ["service", "remove", "--confirm-digest", DIGEST],
      {
        command: "remove",
        confirmation: { digest: DIGEST, kind: "digest" },
        json: false,
        profile: "default",
      },
    ],
  ])("reads %s", (_name, arguments_, expected) => {
    expect(parseServiceCommandLine(arguments_)).toEqual(expected);
  });

  test.each([
    ["no subcommand", ["service"]],
    ["an unknown subcommand", ["service", "restart"]],
    ["a confirmation for start", ["service", "start", "--yes"]],
    ["an unknown option", ["service", "install", "--force"]],
    ["a positional argument", ["service", "show", "default"]],
    ["an option given twice", ["service", "install", "--yes", "--yes"]],
    ["a profile without a value", ["service", "show", "--profile"]],
    ["a profile that is a path", ["service", "show", "--profile", "../x"]],
    ["two confirmations", ["service", "install", "--yes", "--dry-run"]],
    [
      "a digest with --yes",
      ["service", "remove", "--yes", "--confirm-digest", DIGEST],
    ],
    [
      "a digest that is not one",
      ["service", "install", "--confirm-digest", "abc"],
    ],
    ["a confirmation for show", ["service", "show", "--yes"]],
    ["a preview flag for show", ["service", "show", "--dry-run"]],
    ["--updater for remove", ["service", "remove", "--updater", "--yes"]],
  ])("refuses %s", (_name, arguments_) => {
    expect(typeof parseServiceCommandLine(arguments_)).toBe("string");
  });

  test("never echoes a control character from an unknown option", () => {
    expect(
      parseServiceCommandLine(["service", "show", "--\u001B[31m"]),
    ).not.toContain("\u001B");
  });
});

const jsonOf = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
);

/**
 * What systemd prints for `LoadState`: `not-found` for a unit it does not
 * know, `bad-setting` for a known unit whose file state it cannot read (an
 * empty state in `unitFiles`), and `loaded` otherwise.
 */
const loadStateOf = (state: string | undefined): string => {
  if (state === undefined) return "not-found";
  return state === "" ? "bad-setting" : "loaded";
};

/**
 * A systemd user manager that knows the units in `unitFiles` (name to state),
 * runs none of them, and records each script it receives. With `refuseStart`,
 * every start fails as systemd fails one; with `busDown`, every call fails as
 * `systemctl --user` does in a login with no user bus.
 */
const fakeSystemd = (
  unitFiles: Readonly<Record<string, string>> = {},
  refuseStart = false,
  busDown = false,
) => {
  const scripts: string[] = [];
  const unitOf = (script: string) =>
    Object.keys(unitFiles).find((unit) => script.includes(unit));
  const layer = Layer.succeed(
    RemoteCommand,
    RemoteCommand.of({
      run: (script) => {
        scripts.push(script);
        if (busDown)
          return Effect.succeed({
            exitCode: 1,
            stderr: "Failed to connect to bus: No medium found\n",
            stdout: "",
          });
        const unit = unitOf(script);
        const state = unit === undefined ? undefined : unitFiles[unit];
        if (script.includes("systemctl --user start"))
          return Effect.succeed(
            refuseStart
              ? { exitCode: 1, stderr: "Job failed.\n", stdout: "" }
              : { exitCode: 0, stderr: "", stdout: "" },
          );
        return Effect.succeed({
          exitCode: 0,
          stderr: "",
          stdout: `ActiveState=inactive\nLoadState=${loadStateOf(state)}\nMainPID=0\nNRestarts=0\nUnitFileState=${state ?? ""}\nlinger=yes\n`,
        });
      },
      spawn: () => Effect.die("The test manager spawns nothing."),
      target: "--local",
    }),
  );
  return { layer, scripts };
};

/** Runs the Node program's command line on the machine a world describes. */
const cliOn =
  (systemd: ReturnType<typeof fakeSystemd>) =>
  (
    made: ServiceWorld,
    manager: ReturnType<typeof fakeServiceManager>,
    arguments_: readonly string[],
  ) =>
    Effect.gen(function* () {
      const stderr: string[] = [];
      const stdout: string[] = [];
      const exitCode = yield* runNodeCli(arguments_, {
        io: {
          stderr: (text) => {
            stderr.push(text);
          },
          stdout: (text) => {
            stdout.push(text);
          },
        },
        serviceHost: made.request,
        serviceServices: Layer.mergeAll(
          NodeFileSystem.layer,
          manager.layer,
          systemd.layer,
        ),
        version: "0.0.0",
      });
      return { exitCode, stderr: stderr.join(""), stdout: stdout.join("") };
    });

/** The command line on a machine whose systemd user manager knows no unit. */
const cli = cliOn(fakeSystemd());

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

  it.effect(
    "tells a person what a preview would do and how to confirm it",
    () =>
      Effect.gen(function* () {
        const made = yield* serviceWorld({ temporaryDirectory: "/tmp/own" });
        const manager = fakeServiceManager();
        const pinned = `${made.request.layout.binDirectory}:${made.toolDirectory}:`;
        const preview = yield* cli(made, manager, ["service", "install"]);
        expect(preview.exitCode).toBe(0);
        expect(preview.stdout).toContain("Preview, nothing was changed.");
        expect(preview.stdout).toContain(
          `\n  codex       ${made.toolDirectory}\n  claude      not found; Sessions cannot use it. Install it, then run this install again\n  PATH        ${pinned}`,
        );
        expect(preview.stdout).toContain(
          `\n  TMPDIR      ${SERVICE_TEMPORARY}\n  This shell's TMPDIR is /tmp/own: a Node started by hand from it publishes elsewhere`,
        );
        const [, digest = ""] =
          /--confirm-digest ([0-9a-f]{64})\n$/u.exec(preview.stdout) ?? [];
        const applied = yield* cli(made, manager, [
          "service",
          "install",
          "--confirm-digest",
          digest,
        ]);
        expect(applied).toMatchObject({ exitCode: 0, stderr: "" });
        expect(applied.stdout).toContain(
          "Installed the background service of profile default (dev.maia.node.default) and handed it to the service manager to start now and at each login. Check that the Node runs with 'maia-node service show --profile default'; its log is ",
        );
        const shown = yield* cli(made, manager, ["service", "show"]);
        expect(shown.stdout).toContain(
          "installed, loaded, running (pid 4242).",
        );
        expect(shown.stdout).toContain(`\n  PATH        ${pinned}`);
        expect(shown.stdout).toMatch(
          /\n {2}descriptor {2}absent at \S+\/connection\.json\n$/u,
        );
        expect(shown.stdout).not.toMatch(/ready|session/iu);
        expect(preview.stdout).not.toContain("Applying restarts the Node");
        const stopping = yield* cli(made, manager, ["service", "remove"]);
        expect(stopping.stdout).toContain(
          "\n  Applying stops the Node: a turn that a Session of this profile is running is cut off and its result is unknown. When the Node next starts that turn continues as the same turn, with a note to its agent, before any message queued behind it, unless a Run dispatched the turn (the Run owns the retry). The Session waits for a person when the turn was steered or someone asked to interrupt or cancel it, a message sent behind it was cancelled or rejected, the Session changed after the cut, the turn was waiting on a person's answer that the Node cancelled, the Session is past its hourly resume cap, or the Node refuses the resume. In each case the turn ends as cut, and a message queued behind it still runs as written.\nApply it with '--yes'",
        );
        const removed = yield* cli(made, manager, [
          "service",
          "remove",
          "--yes",
        ]);
        expect(removed.stdout).toContain(
          "The Node's state, its log and the installed versions stay.",
        );
      }),
  );

  it.effect(
    "says which definition an install replaces, and calls a file Maia did not write foreign",
    () =>
      Effect.gen(function* () {
        const made = yield* serviceWorld();
        const manager = fakeServiceManager();
        const fileSystem = yield* FileSystem.FileSystem;
        const folder = join(made.request.userHome, "Library/LaunchAgents");
        const path = join(folder, `${SERVICE_LABEL}.plist`);
        yield* fileSystem.makeDirectory(folder, { recursive: true });
        yield* fileSystem.writeFileString(
          path,
          "<!-- Managed by Maia (maia.user-service/v1) -->\nedited by hand\n",
        );
        const preview = yield* cli(made, manager, ["service", "install"]);
        expect(preview.stdout).toContain(
          `\n  Replaces the definition at ${path}, which differs from the one this install writes.\nApply it with '--yes'`,
        );
        yield* fileSystem.writeFileString(path, "<plist/>\n");
        const shown = yield* cli(made, manager, ["service", "show"]);
        expect(shown.stdout).toContain(
          "Background service of profile default: foreign (Maia did not write the definition at the path), not loaded, not running.",
        );
        expect(shown.stdout).not.toContain("\n  PATH ");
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

  it.effect(
    "starts an installed launchd service through the manager, and changes nothing without one",
    () =>
      Effect.gen(function* () {
        const made = yield* serviceWorld();
        const manager = fakeServiceManager();
        const start = () =>
          cli(made, manager, ["service", "start", "--json"]).pipe(
            Effect.flatMap(({ exitCode, stdout }) =>
              Effect.map(jsonOf(stdout), (output) => ({ exitCode, output })),
            ),
          );

        expect(yield* start()).toEqual({
          exitCode: 0,
          output: {
            ok: true,
            result: {
              command: "service.start",
              installed: false,
              label: SERVICE_LABEL,
              manager: "none",
              profile: "default",
              schema: "maia.user-service/v1",
              started: false,
              version: "0.0.0",
            },
          },
        });
        expect(manager.writes()).toEqual([]);

        yield* cli(made, manager, ["service", "install", "--yes"]);
        manager.loaded.delete(SERVICE_LABEL);
        const writes = manager.writes().length;
        expect((yield* start()).output).toMatchObject({
          result: { installed: true, manager: "launchd", started: true },
        });
        expect(
          manager
            .writes()
            .slice(writes)
            .map(([verb]) => verb),
        ).toEqual(["enable", "bootstrap"]);
        expect((yield* start()).output).toMatchObject({
          result: { installed: true, started: false },
        });

        const refused = yield* cli(
          made,
          fakeServiceManager({ refuseLoad: true }),
          ["service", "start", "--json"],
        );
        expect(refused.exitCode).toBe(70);
        expect(refused.stdout).toBe("");
      }),
  );

  it.effect(
    "starts the systemd user unit of the profile on Linux, and prints the command when systemd refuses",
    () =>
      Effect.gen(function* () {
        const made = yield* serviceWorld({ platform: "linux" });
        const manager = fakeServiceManager();
        const unit = "maia-node-work.service";
        const systemd = fakeSystemd({ [unit]: "enabled" });
        const onLinux = cliOn(systemd);
        const started = yield* onLinux(made, manager, [
          "service",
          "start",
          "--profile",
          "work",
        ]);
        expect(started).toMatchObject({
          exitCode: 0,
          stdout: `Asked systemd to start the background service of profile work (${unit}).\n`,
        });
        expect(systemd.scripts.at(-1)).toBe(`systemctl --user start '${unit}'`);
        expect(manager.calls).toEqual([]);

        const none = yield* onLinux(made, manager, ["service", "start"]);
        expect(none.stdout).toBe(
          "No background service of profile default is installed; nothing was started.\n",
        );

        const refused = yield* cliOn(fakeSystemd({ [unit]: "enabled" }, true))(
          made,
          manager,
          ["service", "start", "--profile", "work", "--json"],
        );
        expect(refused.exitCode).toBe(70);
        expect(refused.stderr).toContain(
          `Start it by hand: systemctl --user start '${unit}'`,
        );
      }),
  );

  it.effect(
    "fails closed on Linux when the systemd user manager does not answer and Maia's unit file exists, so no Node starts beside the unit",
    () =>
      Effect.gen(function* () {
        const made = yield* serviceWorld({ platform: "linux" });
        const manager = fakeServiceManager();
        const unit = "maia-node-work.service";
        const fileSystem = yield* FileSystem.FileSystem;
        const units = join(made.request.userHome, ".config/systemd/user");
        yield* fileSystem.makeDirectory(units, { recursive: true });
        yield* fileSystem.writeFileString(join(units, unit), "[Unit]\n");
        const systemd = fakeSystemd({}, false, true);
        const unread = yield* cliOn(systemd)(made, manager, [
          "service",
          "start",
          "--profile",
          "work",
          "--json",
        ]);
        expect(unread.exitCode).toBe(70);
        expect(unread.stdout).toBe("");
        expect(unread.stderr).toContain(
          `did not say whether ${unit} is installed, so nothing was started. Start it by hand: systemctl --user start '${unit}'`,
        );
        expect(
          systemd.scripts.some((script) =>
            script.startsWith("systemctl --user start"),
          ),
        ).toBe(false);
      }),
  );

  it.effect(
    "reports no service on Linux when the systemd user manager does not answer and Maia never wrote the unit file",
    () =>
      Effect.gen(function* () {
        const made = yield* serviceWorld({ platform: "linux" });
        const manager = fakeServiceManager();
        const systemd = fakeSystemd({}, false, true);
        const none = yield* cliOn(systemd)(made, manager, [
          "service",
          "start",
          "--profile",
          "work",
          "--json",
        ]);
        expect(none.exitCode).toBe(0);
        expect(yield* jsonOf(none.stdout)).toMatchObject({
          ok: true,
          result: { installed: false, manager: "none", started: false },
        });
        expect(
          systemd.scripts.some((script) =>
            script.startsWith("systemctl --user start"),
          ),
        ).toBe(false);
      }),
  );

  it.effect(
    "fails closed on Linux for a unit systemd knows but whose file it cannot read, since only a unit it does not know is no service",
    () =>
      Effect.gen(function* () {
        const made = yield* serviceWorld({ platform: "linux" });
        const manager = fakeServiceManager();
        const unit = "maia-node-work.service";
        const systemd = fakeSystemd({ [unit]: "" });
        const unread = yield* cliOn(systemd)(made, manager, [
          "service",
          "start",
          "--profile",
          "work",
          "--json",
        ]);
        expect(unread.exitCode).toBe(70);
        expect(unread.stdout).toBe("");
        expect(unread.stderr).toContain(
          `did not say whether ${unit} is installed, so nothing was started.`,
        );
        expect(
          systemd.scripts.some((script) =>
            script.startsWith("systemctl --user start"),
          ),
        ).toBe(false);
      }),
  );
});

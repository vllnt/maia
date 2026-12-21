import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { layer } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { expect } from "vitest";

import {
  cli,
  cliOn,
  fakeSystemd,
  jsonOf,
} from "../../testing/service-command-cli.js";
import {
  fakeServiceManager,
  SERVICE_LABEL,
  serviceWorld,
} from "../../testing/user-service.js";

layer(NodeFileSystem.layer)("maia-node service", (it) => {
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

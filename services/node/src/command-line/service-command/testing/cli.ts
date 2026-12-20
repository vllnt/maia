import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, Layer, Schema } from "effect";

import { RemoteCommand } from "../../../remote/command/index.js";
import type {
  fakeServiceManager,
  ServiceWorld,
} from "../../../testing/user-service.js";
import { runNodeCli } from "../../index.js";

export const jsonOf = Schema.decodeUnknownEffect(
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
 * What the fake systemd user manager answers `script`: every call fails as
 * `systemctl --user` does in a login with no user bus with `busDown`, a start
 * fails as systemd fails one with `refuseStart`, and any other call reports
 * the unit the script names.
 */
const systemdAnswer = (
  {
    busDown,
    refuseStart,
    unitFiles,
  }: {
    readonly busDown: boolean;
    readonly refuseStart: boolean;
    readonly unitFiles: Readonly<Record<string, string>>;
  },
  script: string,
) => {
  if (busDown)
    return {
      exitCode: 1,
      stderr: "Failed to connect to bus: No medium found\n",
      stdout: "",
    };
  const unit = Object.keys(unitFiles).find((name) => script.includes(name));
  const state = unit === undefined ? undefined : unitFiles[unit];
  if (script.includes("systemctl --user start"))
    return refuseStart
      ? { exitCode: 1, stderr: "Job failed.\n", stdout: "" }
      : { exitCode: 0, stderr: "", stdout: "" };
  return {
    exitCode: 0,
    stderr: "",
    stdout: `ActiveState=inactive\nLoadState=${loadStateOf(state)}\nMainPID=0\nNRestarts=0\nUnitFileState=${state ?? ""}\nlinger=yes\n`,
  };
};

/**
 * A systemd user manager that knows the units in `unitFiles` (name to state),
 * runs none of them, and records each script it receives. With `refuseStart`,
 * every start fails as systemd fails one; with `busDown`, every call fails as
 * `systemctl --user` does in a login with no user bus.
 */
export const fakeSystemd = (
  unitFiles: Readonly<Record<string, string>> = {},
  refuseStart = false,
  busDown = false,
) => {
  const scripts: string[] = [];
  const layer = Layer.succeed(
    RemoteCommand,
    RemoteCommand.of({
      run: (script) => {
        scripts.push(script);
        return Effect.succeed(
          systemdAnswer({ busDown, refuseStart, unitFiles }, script),
        );
      },
      spawn: () => Effect.die("The test manager spawns nothing."),
      target: "--local",
    }),
  );
  return { layer, scripts };
};

/** Runs the Node program's command line on the machine a world describes. */
export const cliOn =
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
export const cli = cliOn(fakeSystemd());

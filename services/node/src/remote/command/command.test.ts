import { existsSync } from "node:fs";

import { ConfigProvider, Effect, Stream } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  parseRemoteCommandLine,
  REMOTE_USAGE,
  remotePlatformLayer,
  runRemoteCommandLine,
} from "../index.js";
import {
  makeTestHome,
  platformLayer,
  removeTestHome,
  type TestHome,
} from "../testing/host.js";
import { SOURCE_BUILD } from "../testing/release.js";

import {
  LOCAL_HOST,
  localEnvironment,
  localRemoteCommand,
  MAX_ENCODED_SCRIPT_BYTES,
  RemoteCommand,
  remoteCommandFor,
  sshRemoteCommand,
} from "./command.js";

let home: TestHome;

beforeAll(async () => {
  home = await makeTestHome({ fakeSystemctl: false });
});

afterAll(async () => {
  await removeTestHome(home);
});

const local = <TValue, TError>(
  effect: Effect.Effect<TValue, TError, RemoteCommand>,
) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provide(localRemoteCommand(home.environment)),
      Effect.provide(platformLayer),
    ),
  );

const run = (
  script: string,
  options?: Parameters<RemoteCommand["Service"]["run"]>[1],
) =>
  local(
    Effect.flatMap(RemoteCommand, (command) => command.run(script, options)),
  );

describe("local remote command", () => {
  it("runs a script with only the given environment and reports its streams", async () => {
    const result = await run(
      'printf "%s|%s" "$HOME" "${SSH_AUTH_SOCK:-none}"; printf oops >&2; exit 3',
    );
    expect(result).toEqual({
      exitCode: 3,
      stderr: "oops",
      stdout: `${home.home}|none`,
    });
  });

  it("streams standard input into the script", async () => {
    const result = await run("wc -c | tr -d ' '", {
      stdin: Stream.make(new Uint8Array(70_000).fill(65)),
    });
    expect(result.stdout.trim()).toBe("70000");
  });

  it("gives the script end of file when there is no input", async () => {
    const result = await run("cat; echo done");
    expect(result.stdout).toBe("done\n");
  });

  it("bounds the output it keeps", async () => {
    const error = await local(
      Effect.flatMap(RemoteCommand, (command) =>
        command.run("head -c 2000000 /dev/zero").pipe(Effect.flip),
      ),
    );
    expect(error.reason).toBe("output_too_large");
  });

  it("stops a script at its deadline", async () => {
    const error = await local(
      Effect.flatMap(RemoteCommand, (command) =>
        command.run("sleep 5", { deadline: "200 millis" }).pipe(Effect.flip),
      ),
    );
    expect(error.reason).toBe("deadline_exceeded");
  });

  it("refuses a script too large for one remote argument before running it", async () => {
    const marker = `${home.home}/ran`;
    const script = `touch '${marker}'\n# ${"x".repeat(MAX_ENCODED_SCRIPT_BYTES)}`;
    const error = await local(
      Effect.flatMap(RemoteCommand, (command) =>
        command.run(script).pipe(Effect.flip),
      ),
    );
    expect(error.reason).toBe("script_too_large");
    expect(existsSync(marker)).toBe(false);
  });
});

describe("SSH remote command", () => {
  it("refuses a host that could become an ssh option", async () => {
    const exit = await Effect.runPromiseExit(
      Effect.flatMap(RemoteCommand, (command) => command.run("true")).pipe(
        Effect.provide(sshRemoteCommand("-oProxyCommand=sh")),
        Effect.provide(platformLayer),
      ),
    );
    expect(exit._tag).toBe("Failure");
  });
});

const targetOf = (host: string) =>
  Effect.runPromise(
    Effect.map(RemoteCommand, (command) => command.target).pipe(
      Effect.provide(remoteCommandFor(host)),
      Effect.provide(platformLayer),
    ),
  );

describe("the local target", () => {
  it("runs this machine for the local host and SSH for any other", async () => {
    expect(await targetOf(LOCAL_HOST)).toBe("local");
    expect(await targetOf("node-a")).toBe("ssh:node-a");
    expect(await targetOf("local")).toBe("ssh:local");
  });

  it("probes this machine through the command line in a temporary HOME", async () => {
    const command = parseRemoteCommandLine([
      "remote",
      "probe",
      "--local",
      "--json",
      "--root",
      `${home.home}/.maia`,
    ]);
    if (typeof command === "string") throw new Error(command);
    const out: string[] = [];
    const errors: string[] = [];
    const exit = await Effect.runPromise(
      runRemoteCommandLine(command, {
        io: {
          stderr: (text) => errors.push(text),
          stdout: (text) => out.push(text),
        },
        release: SOURCE_BUILD,
        version: "0.0.0",
      }).pipe(
        Effect.provide(remotePlatformLayer),
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({ env: home.environment }),
          ),
        ),
      ),
    );
    expect(errors.join("")).not.toContain("ssh");
    const reply = JSON.parse(out.join("")) as {
      readonly result: {
        readonly blockers: readonly unknown[];
        readonly supported: boolean;
      };
    };
    // 0 for a supported machine, 69 for one that cannot run a contained Node
    // (no Linux user manager, macOS): the exit code and the probe agree.
    expect([0, 69]).toContain(exit);
    expect(reply.result.supported).toBe(exit === 0);
    expect(reply.result.blockers.length === 0).toBe(exit === 0);
    expect(JSON.stringify(reply)).toContain(home.home);
  });

  it("documents --local on every command that takes a host", () => {
    const hosted = REMOTE_USAGE.filter((line) => line.includes("<ssh-host>"));
    expect(hosted).toHaveLength(4);
    expect(
      hosted.every((line) => line.includes("(<ssh-host> | --local)")),
    ).toBe(true);
  });

  it("passes a script the allowlisted variables and no token", async () => {
    const environment = await Effect.runPromise(
      localEnvironment.pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({
              env: Object.fromEntries([
                ["GH_TOKEN", "secret"],
                ["HOME", "/h"],
                ["PATH", "/p"],
              ]),
            }),
          ),
        ),
      ),
    );
    expect(environment).toEqual(
      Object.fromEntries([
        ["HOME", "/h"],
        ["PATH", "/p"],
      ]),
    );
  });
});

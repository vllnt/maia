import { existsSync } from "node:fs";

import { Effect, Stream } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  makeTestHome,
  platformLayer,
  removeTestHome,
  type TestHome,
} from "../testing/host.js";

import {
  localRemoteCommand,
  MAX_ENCODED_SCRIPT_BYTES,
  RemoteCommand,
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

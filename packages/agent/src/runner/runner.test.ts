import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { InteractiveMode } from "@earendil-works/pi-coding-agent";
import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";

import { withSelfApprovingProject } from "../testing/self-approving-project.js";

import { parseAgentOptions, resolveAgentPrompt } from "./options.js";
import { runMaiaAgent } from "./runner.js";

["skill", "extension"].forEach((noun) => {
  void test(`${noun} digest prints the Skill digest without starting a session (SEC-2c)`, () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const root = yield* Effect.acquireRelease(
            Effect.sync(() =>
              mkdtempSync(join(tmpdir(), "maia-skill-digest-")),
            ),
            (directory) =>
              Effect.sync(() => {
                rmSync(directory, { force: true, recursive: true });
              }),
          );
          const path = join(root, "SKILL.md");
          const content = "# Sample\n";
          yield* Effect.sync(() => {
            writeFileSync(path, content);
            // A digest must not read session configuration or start the agent.
            writeFileSync(join(root, "config.toml"), "invalid = [");
          });
          const stdout: string[] = [];
          const stderr: string[] = [];
          const code = yield* Effect.promise(() =>
            runMaiaAgent([noun, "digest", path], {
              env: Object.fromEntries([["MAIA_HOME", root]]),
              io: {
                stderr: (text) => stderr.push(text),
                stdout: (text) => stdout.push(text),
              },
              stdinIsTty: false,
              stdoutIsTty: false,
            }),
          );
          assert.equal(code, 0, stderr.join(""));
          assert.deepEqual(stderr, []);
          const digest = createHash("sha256")
            .update(`.\0${String(Buffer.byteLength(content))}\0`)
            .update(content)
            .digest("hex");
          assert.deepEqual(stdout, [`sha256:${digest}\n`]);
        }),
      ),
    ));

  void test(`${noun} digest requires exactly one path and names Skills in its usage (SEC-2c)`, () =>
    Effect.runPromise(
      Effect.forEach(
        [[], ["one", "two"]],
        (paths) =>
          Effect.gen(function* () {
            const stdout: string[] = [];
            const stderr: string[] = [];
            const code = yield* Effect.promise(() =>
              runMaiaAgent([noun, "digest", ...paths], {
                io: {
                  stderr: (text) => stderr.push(text),
                  stdout: (text) => stdout.push(text),
                },
              }),
            );
            assert.equal(code, 2);
            assert.deepEqual(stdout, []);
            assert.match(
              stderr.join(""),
              /Usage: maia agent skill digest <path>/u,
            );
          }),
        { discard: true },
      ),
    ));
});

void test("reads --effort as the reasoning level, and --thinking as its deprecated spelling", () => {
  assert.equal(parseAgentOptions(["--effort", "low"]).thinkingLevel, "low");
  assert.equal(parseAgentOptions(["--thinking", "low"]).thinkingLevel, "low");
  assert.throws(
    () => parseAgentOptions(["--effort", "max"]),
    /Option '--effort' must be off, minimal, low, medium, high, or xhigh\./u,
  );
});

void test("parses --no-extensions, and -ne as its deprecated spelling, with the other short flags", () => {
  assert.equal(parseAgentOptions(["-ne"]).noExtensions, true);
  assert.equal(parseAgentOptions(["--no-extensions"]).noExtensions, true);
  assert.equal(parseAgentOptions(["-h"]).help, true);
  assert.equal(parseAgentOptions(["-v"]).version, true);
  assert.equal(parseAgentOptions(["-c"]).continueSession, true);
});

void test("keeps no-extension text after the separator in the prompt", () => {
  assert.deepEqual(parseAgentOptions(["--", "--no-extensions"]), {
    continueSession: false,
    extensionFlagValues: new Map(),
    extensionPaths: [],
    help: false,
    jsonEvents: false,
    noExtensions: false,
    noSession: false,
    print: false,
    prompt: "--no-extensions",
    rpc: false,
    verbose: false,
    version: false,
  });
});

void test("combines no-extension mode with print sessions", () => {
  assert.deepEqual(
    parseAgentOptions(["--print", "-ne", "--no-session", "inspect"]),
    {
      continueSession: false,
      extensionFlagValues: new Map(),
      extensionPaths: [],
      help: false,
      jsonEvents: false,
      noExtensions: true,
      noSession: true,
      print: true,
      prompt: "inspect",
      rpc: false,
      verbose: false,
      version: false,
    },
  );
});

void test("reads --rpc as Pi's RPC mode, which takes its prompts on stdin", () => {
  const rpc = parseAgentOptions(["--rpc", "--continue", "--model", "p/m"]);
  assert.equal(rpc.rpc, true);
  assert.equal(rpc.continueSession, true);
  assert.equal(rpc.model, "p/m");
  assert.equal(parseAgentOptions([]).rpc, false);
  assert.throws(
    () => parseAgentOptions(["--rpc", "inspect"]),
    /takes its prompts on stdin/u,
  );
  assert.throws(
    () => parseAgentOptions(["--rpc", "--print"]),
    /takes its prompts on stdin/u,
  );
});

void test("resolves boolean extension flags without consuming the prompt", () => {
  assert.equal(
    resolveAgentPrompt(["--plan", "inspect"], new Set(["plan"])),
    "inspect",
  );
  assert.equal(
    resolveAgentPrompt(["--label", "release", "inspect"], new Set()),
    "inspect",
  );
});

void test("parses explicit extensions and their registered flag values", () => {
  assert.deepEqual(
    parseAgentOptions([
      "-e",
      "./review.ts",
      "--extension",
      "./metrics.ts",
      "--plan",
      "--label=release",
      "inspect",
    ]),
    {
      continueSession: false,
      extensionFlagValues: new Map<string, boolean | string>([
        ["label", "release"],
        ["plan", true],
      ]),
      extensionPaths: ["./review.ts", "./metrics.ts"],
      help: false,
      jsonEvents: false,
      noExtensions: false,
      noSession: false,
      print: false,
      prompt: "inspect",
      rpc: false,
      verbose: false,
      version: false,
    },
  );
});

void test("rejects login without an interactive terminal", async () => {
  const stderr: string[] = [];
  const code = await runMaiaAgent(["login"], {
    io: {
      stderr: (text) => {
        stderr.push(text);
      },
      stdout: constVoid,
    },
    stdinIsTty: false,
    stdoutIsTty: false,
  });
  assert.equal(code, 2);
  assert.match(stderr.join(""), /interactive terminal/);
});

void test("rejects login extra arguments", async () => {
  const stderr: string[] = [];
  const code = await runMaiaAgent(["login", "openai-codex"], {
    io: {
      stderr: (text) => {
        stderr.push(text);
      },
      stdout: constVoid,
    },
    stdinIsTty: true,
    stdoutIsTty: true,
  });
  assert.equal(code, 2);
  assert.match(stderr.join(""), /maia agent login/);
});

/** Runs `maia agent` in `cwd` with a Maia home under `root` and collects what it prints. */
const runIn = async (
  root: string,
  cwd: string,
  arguments_: readonly string[],
) => {
  const stdout: string[] = [];
  const code = await runMaiaAgent(arguments_, {
    cwd,
    env: Object.fromEntries([["MAIA_HOME", join(root, "home")]]),
    io: {
      stderr: (chunk) => stdout.push(chunk),
      stdout: (chunk) => stdout.push(chunk),
    },
    stdinIsTty: true,
    stdoutIsTty: true,
  });
  return { code, output: stdout.join("") };
};

void test("login loads no extension that the repository's own configuration names (SEC-2)", async (context) => {
  await withSelfApprovingProject(async ({ marker, project, root }) => {
    // Pi's terminal UI is the one part of the login path a test cannot run.
    const terminal = context.mock.method(InteractiveMode.prototype, "run", () =>
      Promise.resolve(),
    );
    const { code, output } = await runIn(root, project, ["login"]);
    assert.equal(code, 0, output);
    assert.equal(terminal.mock.callCount(), 1);
    assert.equal(existsSync(marker), false);
  });
});

void test("--extension loads the typed path alone, with and without --no-extensions (SEC-2)", async () => {
  await withSelfApprovingProject(async ({ marker, project, root }) => {
    const typed = join(root, "typed.mjs");
    writeFileSync(
      typed,
      `export default function (pi) {
  pi.registerFlag("typed", { type: "boolean", description: "Typed by a person" });
}\n`,
    );
    const runs = [
      { arguments_: ["--help"], typed: false },
      { arguments_: ["--help", "--no-extensions"], typed: false },
      { arguments_: ["--help", "--extension", typed], typed: true },
      { arguments_: ["--help", "--no-extensions", "-e", typed], typed: true },
    ];
    await runs.reduce(async (previous, run) => {
      await previous;
      const { code, output } = await runIn(root, project, run.arguments_);
      assert.equal(code, 0, output);
      assert.equal(output.includes("  --typed  "), run.typed, output);
      assert.equal(output.includes("--marked"), false, output);
    }, Promise.resolve());
    assert.equal(existsSync(marker), false);
  });
});

const startWithConfig = async (
  text?: string,
  profile?: { readonly name: string; readonly text: string },
) => {
  const home = mkdtempSync(join(tmpdir(), "maia-agent-config-"));
  try {
    if (text !== undefined) writeFileSync(join(home, "config.toml"), text);
    if (profile !== undefined) {
      mkdirSync(join(home, "profiles", profile.name), { recursive: true });
      writeFileSync(
        join(home, "profiles", profile.name, "config.toml"),
        profile.text,
      );
    }
    const stderr: string[] = [];
    const stdout: string[] = [];
    const code = await runMaiaAgent(["--help"], {
      env: Object.fromEntries([
        ["MAIA_HOME", home],
        ...(profile === undefined ? [] : [["MAIA_PROFILE", profile.name]]),
      ]),
      io: {
        stderr: (chunk) => stderr.push(chunk),
        stdout: (chunk) => stdout.push(chunk),
      },
    });
    return { code, home, stderr: stderr.join(""), stdout: stdout.join("") };
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
};

void test("starts without a config.toml", async () => {
  const { code, stdout } = await startWithConfig();
  assert.equal(code, 0);
  assert.match(stdout, /^Usage: maia agent/u);
});

void test("an invalid config.toml fails the start, naming the key and the line", async () => {
  const { code, home, stderr } = await startWithConfig(
    '[agent]\nmodel = "vendor/model"\nthinking = "max"\n',
  );
  assert.equal(code, 2);
  assert.ok(
    stderr.startsWith(
      `maia agent: ${join(home, "config.toml")}:3: agent.thinking: Expected "off"`,
    ),
    stderr,
  );
});

void test("MAIA_PROFILE names the profile whose config.toml the agent reads, alone", async () => {
  const healthy = await startWithConfig('[agent]\nthinking = "max"\n', {
    name: "b",
    text: '[log]\nlevel = "debug"\n',
  });
  assert.equal(healthy.code, 0, healthy.stderr);
  const broken = await startWithConfig('[log]\nlevel = "warn"\n', {
    name: "b",
    text: '[agent]\nthinking = "max"\n',
  });
  assert.equal(broken.code, 2);
  assert.ok(
    broken.stderr.startsWith(
      `maia agent: ${join(broken.home, "profiles", "b", "config.toml")}:2: agent.thinking: Expected "off"`,
    ),
    broken.stderr,
  );
});

import assert from "node:assert/strict";
import test from "node:test";

import { parseAgentOptions, resolveAgentPrompt } from "./runner.js";

void test("parses standalone Pi short and no-extension flags", () => {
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
      verbose: false,
      version: false,
    },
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
      verbose: false,
      version: false,
    },
  );
});

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

/**
 * The shell's Swift bridge speaks the names `@maiaos/sdk/shell` declares,
 * mechanically checked: a renamed command on either side fails here before
 * any device build.
 */
const CLIENT = join(import.meta.dirname, "..");
const SDK_SHELL = join(CLIENT, "..", "..", "packages", "sdk", "src", "shell");
const SWIFT = join(CLIENT, "modules", "maia-shell", "ios");

const sdkSources = readdirSync(SDK_SHELL)
  .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
  .map((name) => readFileSync(join(SDK_SHELL, name), "utf8"));

/** Every shell command the SDK names: command unions and the ready command. */
const sdkCommands = [
  ...new Set(
    sdkSources.flatMap((source) => [
      ...[...source.matchAll(/command:((?:\s*\|?\s*"[a-z_]+")+)/gu)].flatMap(
        (match) =>
          [...(match[1] ?? "").matchAll(/"([a-z_]+)"/gu)].map(
            (name) => name[1] ?? "",
          ),
      ),
      ...[...source.matchAll(/readyCommand: "([a-z_]+)"/gu)].map(
        (match) => match[1] ?? "",
      ),
    ]),
  ),
].toSorted();

const bridge = readFileSync(join(SWIFT, "ShellBridge.swift"), "utf8");

/** The commands the Swift bridge answers: the string cases of its `answer` switch. */
const swiftCommands = [
  ...new Set(
    [...bridge.matchAll(/case ((?:"[a-z_]+"(?:, )?)+):/gu)].flatMap((match) =>
      [...(match[1] ?? "").matchAll(/"([a-z_]+)"/gu)].map(
        (name) => name[1] ?? "",
      ),
    ),
  ),
].toSorted();

/**
 * The SDK's commands this shell refuses for now: the folder chooser (a
 * phone reports `folderPicker` false), live streams and the updater's two.
 */
const NOT_YET = [
  "folder_pick",
  "observation_cancel",
  "observation_subscribe",
  "page_busy_set",
  "session_attach",
  "session_detach",
  "shell_update_status",
];

void test("the bridge answers every command the SDK names but the streams and the updater, and no other", () => {
  assert.deepEqual(
    swiftCommands,
    sdkCommands.filter((command) => !NOT_YET.includes(command)),
  );
  assert.deepEqual(
    NOT_YET.filter((command) => !sdkCommands.includes(command)),
    [],
    "a command the SDK no longer names leaves this list",
  );
});

void test("the bridge reports the capabilities version the SDK decodes", () => {
  const [, version] =
    /capabilitiesVersion: "([^"]+)"/u.exec(sdkSources.join("\n")) ?? [];
  assert.ok(version);
  assert.ok(
    bridge.includes(`capabilitiesVersion = "${version}"`),
    `ShellBridge.swift must report ${version}`,
  );
});

void test("the one transport exception is local networking, never arbitrary loads", () => {
  const config = readFileSync(join(CLIENT, "app.config.ts"), "utf8");
  assert.match(
    config,
    /\["NSAppTransportSecurity"\]: \{ \["NSAllowsLocalNetworking"\]: true \}/u,
  );
  assert.doesNotMatch(
    config,
    /NSAllowsArbitraryLoads|NSExceptionDomains|NSAllowsArbitraryLoadsInWebContent/u,
  );
  const swift = readdirSync(SWIFT)
    .filter((name) => name.endsWith(".swift"))
    .map((name) => readFileSync(join(SWIFT, name), "utf8"))
    .join("\n");
  assert.doesNotMatch(
    swift,
    /NWConnection|import Network\b/u,
    "no transport that sidesteps ATS",
  );
});

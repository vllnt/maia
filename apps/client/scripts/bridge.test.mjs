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
 * phone reports `folderPicker` false), live streams, the updater's
 * three, the native menu bar, which a phone has none of, and the app icon
 * badge. The shell refuses them as `request_denied`, which the SDK reads
 * as `invalid_request`, so the page stops asking for updates.
 */
const NOT_YET = [
  "folder_pick",
  "observation_cancel",
  "observation_subscribe",
  "page_busy_set",
  "session_attach",
  "session_detach",
  "shell_badge_set",
  "shell_menu_bind",
  "shell_update_apply",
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

void test("a sign-out forgets the pairing: the bridge's unpairing deletes the Keychain item and answers null", () => {
  assert.match(
    bridge,
    /case "shell_unpair":\s+return PairingStore\.forget\(\)\s+\? \.success\(NSNull\(\)\)/u,
  );
  const store = readFileSync(join(SWIFT, "PairingStore.swift"), "utf8");
  assert.match(
    store,
    /static func forget\(\) -> Bool \{\s+let deleted = SecItemDelete\(query as CFDictionary\)\s+return deleted == errSecSuccess \|\| deleted == errSecItemNotFound/u,
  );
  // The capability the page gates its sign-out on stays reported.
  assert.match(bridge, /"pairing": true/u);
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

const handler = readFileSync(join(SWIFT, "ExportSchemeHandler.swift"), "utf8");

void test("the HTML preview's frame document goes out with apps/web's own frame policy", async () => {
  const { FRAME_POLICY } = await import("../../web/src/html-preview/policy.ts");
  assert.ok(
    handler.includes(`static let framePolicy =\n    "${FRAME_POLICY}"`),
    "ExportSchemeHandler.swift must send FRAME_POLICY as apps/web declares it",
  );
});

void test("a page's policy runs only this origin's scripts and its own inline scripts by digest", () => {
  assert.match(handler, /"script-src 'self'"\] \+ scriptHashes/u);
  assert.match(handler, /'sha256-/u);
  assert.doesNotMatch(
    handler,
    /script-src[^"]*'unsafe-(?:inline|eval)'[^"]*"\][^\n]*scriptHashes/u,
  );
  assert.match(handler, /"frame-ancestors 'none'"/u);
  assert.match(handler, /"object-src 'none'"/u);
  assert.match(handler, /"base-uri 'none'"/u);
});

void test("the Node's address is dotted decimal without a sign or a leading zero, as the protocol reads it", () => {
  assert.match(bridge, /label\.count == 1 \|\| label\.first != "0"/u);
  assert.match(bridge, /\$0\.isASCII && \$0\.isNumber/u);
});

const NODE = join(CLIENT, "..", "..", "services", "node", "src");

/**
 * The body of `const <name> = (` up to its closing `};` in a TypeScript source.
 * @param {string} source @param {string} name @returns {string}
 */
const functionBody = (source, name) => {
  const start = source.search(new RegExp(`const ${name} = \\(`, "u"));
  assert.ok(start >= 0, `${name} is gone`);
  return source.slice(start, source.indexOf("\n};", start));
};

/**
 * The Swift function `name`, up to the next declaration.
 * @param {string} source @param {string} name @returns {string}
 */
const swiftFunction = (source, name) => {
  const start = source.indexOf(`func ${name}(`);
  assert.ok(start >= 0, `${name} is gone`);
  const next = source
    .slice(start + 1)
    .search(/\n {2}(?:private |static )*func /u);
  return source.slice(start, next < 0 ? undefined : start + 1 + next);
};

void test("the shell forgets its pairing on exactly the refusals the Node gives a credential lookup", () => {
  const store = readFileSync(join(NODE, "pairing", "store.ts"), "utf8");
  // The HTTP status of each error the Node's operation route answers with.
  const statuses = readFileSync(
    join(NODE, "runtime", "node-api", "request", "answer-status.ts"),
    "utf8",
  );
  const [, code] =
    /const refusal = \(message: string\) =>\s+makeNodeRuntimeError\("([a-z_]+)", message\);/u.exec(
      store,
    ) ?? [];
  assert.ok(code, "store.ts refuses a pairing secret with one code");
  assert.ok(
    statuses.includes(`["${code}", 401]`),
    `the Node answers ${code} with 401`,
  );
  assert.ok(bridge.includes(`pairingRefusalCode = "${code}"`));
  // A credential lookup: the digest finds no row, or the Node revoked or expired the credential.
  const nodeMessages = ["resolvePairingDigest", "credentialPrincipal"]
    .flatMap((name) => [
      ...functionBody(store, name).matchAll(/refusal\(\s*"([^"]+)"/gu),
    ])
    .map((match) => match[1])
    .toSorted();
  assert.ok(nodeMessages.length > 0);
  const [, list = ""] =
    /pairingRefusals: Set<String> = \[([^\]]+)\]/u.exec(bridge) ?? [];
  const swiftMessages = [...list.matchAll(/"([^"]+)"/gu)]
    .map((match) => match[1])
    .toSorted();
  assert.deepEqual(swiftMessages, nodeMessages);
});

void test("only a request the Node refused as a pairing forgets it, and the refusal is read from the error alone", () => {
  assert.match(
    swiftFunction(bridge, "request"),
    /if case \.failure\(let refusal\) = outcome, refusal\.pairingRefused \{ PairingStore\.forget\(pairing\) \}/u,
  );
  const refuses = swiftFunction(bridge, "refusesPairing");
  [
    'root["payload"]',
    'payload["error"]',
    'error["code"]',
    'error["message"]',
  ].forEach((read) => {
    assert.ok(refuses.includes(read), `refusesPairing reads ${read}`);
  });
  const store = readFileSync(join(SWIFT, "PairingStore.swift"), "utf8");
  assert.match(store, /guard load\(\) == pairing else \{ return \}/u);
});

void test("a web content process that dies reloads the page within a bound", () => {
  const view = readFileSync(join(SWIFT, "MaiaShellView.swift"), "utf8");
  assert.match(view, /func webViewWebContentProcessDidTerminate\(/u);
  assert.match(view, /reloadsPerMinute = \d+/u);
  assert.match(view, /ProcessInfo\.processInfo\.systemUptime/u);
  assert.doesNotMatch(
    view,
    /Date\(\)/u,
    "the window runs on the monotonic clock",
  );
});

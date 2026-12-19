import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { pathToFileURL } from "node:url";

/**
 * The shell's Swift bridge speaks the names `@maiaos/sdk/shell` declares,
 * mechanically checked: a renamed command on either side fails here before
 * any device build.
 */
const CLIENT = join(import.meta.dirname, "..");
const PROTOCOL_POLICY = join(
  CLIENT,
  "..",
  "..",
  "packages",
  "protocol",
  "src",
  "local-node",
  "node-api",
  "policy.ts",
);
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
const relay = readFileSync(join(SWIFT, "StreamRelay.swift"), "utf8");
const view = readFileSync(join(SWIFT, "MaiaShellView.swift"), "utf8");
const podspec = readFileSync(join(SWIFT, "MaiaShell.podspec"), "utf8");
const config = readFileSync(join(CLIENT, "app.config.ts"), "utf8");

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
 * phone reports `folderPicker` false), the Desktop updater's three, and the
 * native menu bar, which a phone has none of. The shell refuses them as
 * `request_denied`, which the SDK reads as `invalid_request`.
 */
const NOT_YET = [
  "folder_pick",
  "page_busy_set",
  "shell_menu_bind",
  "shell_update_apply",
  "shell_update_status",
];

void test("the bridge answers every command the SDK names including streams and badge, except Desktop-only chrome and updater", () => {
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

const store = readFileSync(join(SWIFT, "PairingStore.swift"), "utf8");

void test("a sign-out ends one Node's streams and forgets its pairing in the Keychain", () => {
  assert.match(
    bridge,
    /case "shell_unpair":[\s\S]*?guard named == nil \|\| named is String else[\s\S]*?endStreams \{ \$0 == id \}\s+return PairingStore\.forget\(id: id\)\s+\? \.success\(NSNull\(\)\)/u,
  );
  assert.match(
    store,
    /let deleted = SecItemDelete\(query\(account\) as CFDictionary\)\s+return deleted == errSecSuccess \|\| deleted == errSecItemNotFound/u,
  );
  // The capability the page gates its sign-out on stays reported.
  assert.match(bridge, /"pairing": true/u);
});

void test("each paired Node keeps its own Keychain item, listed without its credential", () => {
  assert.match(store, /private static let nodePrefix = "node:"/u);
  assert.match(store, /private static let legacy = "node"/u);
  const list = /static func list\(\)[\s\S]*?\n {2}\}/u.exec(store)?.[0] ?? "";
  assert.match(list, /kSecReturnAttributes as String: true/u);
  assert.doesNotMatch(list, /kSecReturnData/u);
  // A pick ends every other Node's streams; a request names a paired Node or none.
  assert.match(
    bridge,
    /case "shell_node_select":[\s\S]*?PairingStore\.select\(id\)[\s\S]*?endStreams \{ \$0 != id \}/u,
  );
  assert.match(
    bridge,
    /guard let named = target else \{ return true \}[\s\S]*?return text == "local" \|\| text\.hasPrefix\("paired:"\)/u,
  );
  assert.match(store, /case nil, "local" as String:/u);
  assert.match(relay, /ShellBridge\.isPairedTarget\(parameters\["target"\]\)/u);
  assert.match(
    bridge,
    /requestsAtOnce = 4\s+private static let requestsInAll = 16/u,
  );
});

void test("the active Node follows a pick, a pairing and a removal", () => {
  // A pick checks the Node by its attributes; a removal of the active Node
  // moves the pointer to the next one, or deletes it with the last pairing.
  assert.match(
    store,
    /static func select\(_ id: String\) -> Bool \{\s+list\(\)\.contains \{ \$0\.id == id \}/u,
  );
  assert.match(
    swiftFunction(store, "forget"),
    /guard let next = list\(\)\.first\?\.id else \{ return delete\(active\) \}\s+return write\(active, Data\(next\.utf8\)\)/u,
  );
  // A new pairing keeps the canonical origin and ends every other Node's streams.
  assert.match(
    swiftFunction(bridge, "pair"),
    /let kept = origin\.absoluteString[\s\S]*?Pairing\(origin: kept,[\s\S]*?endStreams \{ \$0 != paired \}/u,
  );
});

/** @param {string} source @param {string} name */
const protocolConstant = (source, name) => {
  const [, value] =
    new RegExp(`${name} = (?:"([^"]+)"|([0-9_]+))`, "u").exec(source) ?? [];
  const found =
    value ??
    /([0-9_]+)/u.exec(
      new RegExp(`${name} = ([0-9_]+)`, "u").exec(source)?.[1] ?? "",
    )?.[1];
  assert.ok(found, `missing ${name}`);
  return found;
};

void test("StreamRelay matches the Node's WebSocket path, subprotocol, pairing auth and frame bound", () => {
  const policy = readFileSync(PROTOCOL_POLICY, "utf8");
  assert.ok(
    relay.includes(
      `observationPath = "${protocolConstant(policy, "NODE_API_OBSERVATION_PATH")}"`,
    ),
  );
  assert.ok(
    relay.includes(
      `observationProtocol = "${protocolConstant(policy, "NODE_API_WEBSOCKET_PROTOCOL")}"`,
    ),
  );
  assert.ok(
    bridge.includes(
      `pairingScheme = "${protocolConstant(policy, "NODE_API_PAIRING_SCHEME")}"`,
    ),
  );
  assert.ok(
    relay.includes(
      `maximumFrameBytes = ${protocolConstant(policy, "MAX_NODE_API_OBSERVATION_FRAME_BYTES")}`,
    ),
  );
  assert.match(relay, /case \.observation: return "observe\.events"/u);
  assert.match(relay, /case \.sessionAttach: return "session\.attach"/u);
});

void test("StreamRelay uses Void reader tasks, EMSGSIZE frame error mapping, and no-redirect session delegate", () => {
  assert.match(
    relay,
    /Task<Void, Never> \{ @MainActor \[weak self\] in\s+guard let self else \{ return \}/u,
  );
  assert.match(relay, /POSIXErrorCode\.EMSGSIZE\.rawValue/u);
  assert.doesNotMatch(relay, /URLError[\s\S]*?\.messageTooLong/u);
  assert.match(
    bridge,
    /willPerformHTTPRedirection[\s\S]*?completionHandler\(nil\)/u,
  );
});

void test("MaiaShellView delivers stream frames bound to the document generation and handles provisional navigation lifecycle", () => {
  assert.match(
    view,
    /return window\.__MAIA_SHELL__\?\._deliver\?\.\(id, event, documentId\) === true;/u,
  );
  assert.match(
    view,
    /func webView\(_ webView: WKWebView, didStartProvisionalNavigation[\s\S]*?bridge\.beginProvisionalNavigation\(navigation\)/u,
  );
  assert.match(
    view,
    /func webView\(_ webView: WKWebView, didCommit[\s\S]*?bridge\.commitNavigation\(navigation\)/u,
  );
  assert.match(
    view,
    /func webView\(\s*_ webView: WKWebView,\s*didFailProvisionalNavigation[\s\S]*?bridge\.failProvisionalNavigation\(navigation\)/u,
  );
  assert.match(
    view,
    /func webViewWebContentProcessDidTerminate\(_ webView: WKWebView\) \{\s+bridge\.advanceDocument\(\)/u,
  );
});

void test("ShellBridge binds queued subscriptions to the originating document and settles failed provisional navigations", () => {
  assert.match(
    bridge,
    /let originDocument = document\s+let originEpoch = navigationEpoch\s+let originAckGeneration = relayAckGeneration\s+Task \{ @MainActor in/u,
  );
  assert.match(
    bridge,
    /guard originDocument == document else \{\s+return \.failure\(Refusal\(\s+reason: "cancelled_before_dispatch"/u,
  );
  assert.match(
    bridge,
    /func failProvisionalNavigation\(_ navigation: WKNavigation\?\)[\s\S]*?settleTargets\(targets\.filter \{ \$0\.document == document \}\)/u,
  );
  assert.match(
    relay,
    /guard slots\[id\]\?\.opening == opening, isCurrent\(\) else \{/u,
  );
  assert.match(
    relay,
    /if let slot = slots\[id\], slot\.target\.document == document \{/u,
  );
});

const workflow = readFileSync(
  join(CLIENT, "..", "..", ".github", "workflows", "ios-maestro.yml"),
  "utf8",
);

const stageScriptOf = () => {
  const match =
    /id: stage_artifacts[\s\S]*?run: \|\n([\s\S]*?)\n {6}- name: Keep the sanitized Maestro screenshots/u.exec(
      workflow,
    );
  assert.ok(match?.[1], "missing stage_artifacts run script");
  return match[1].replaceAll(/^ {10}/gmu, "");
};

void test("seeded Maestro confines relay acks to a generation-bound loopback tap and gates uploads", () => {
  const runner = readFileSync(join(CLIENT, "scripts", "maestro.sh"), "utf8");
  const harness = readFileSync(
    join(CLIENT, "scripts", "maestro-node.mjs"),
    "utf8",
  );
  assert.match(
    runner,
    /MAIA_EXPECT_REPLY=\$\{MAIA_EXPECT_REPLY:-\$MAIA_SEND_TEXT\} #\$n\$\{MAIA_EXPECT_REPLY:\+\.\*\}/u,
  );
  assert.match(harness, /startSeededMobileNode/u);
  assert.match(harness, /verifySeededRelay/u);
  assert.match(
    workflow,
    /if: \$\{\{ !cancelled\(\) && steps\.stage_artifacts\.outcome == 'success' \}\}/u,
  );
  assert.match(
    workflow,
    /path: \.artifacts\/maestro-upload\/\*\*\/takeScreenshot\/\*\.png/u,
  );
  assert.doesNotMatch(workflow, /path:\s*\|\s*\n\s*\.artifacts\/maestro\s*\n/u);
});

void test("seeded Maestro runs boot-not-paired before minting the pairing code and settles pair inputs", () => {
  const runner = readFileSync(join(CLIENT, "scripts", "maestro.sh"), "utf8");
  const harness = readFileSync(
    join(CLIENT, "scripts", "maestro-node.mjs"),
    "utf8",
  );
  const pairFlow = readFileSync(
    join(CLIENT, "maestro", "subflows", "pair.yaml"),
    "utf8",
  );
  assert.match(runner, /\[ "\$\{MAIA_SKIP_BOOT:-0\}" = 1 \] && selected=""/u);
  assert.ok(
    harness.indexOf("BOOT_MAESTRO_ENV") <
      harness.indexOf("startSeededMobileNode("),
    "boot-not-paired must run before startSeededMobileNode mints the 10-minute pairing code",
  );
  assert.match(harness, /\["MAIA_SKIP_BOOT"\]: "1"/u);
  assert.match(pairFlow, /- inputText: "\$\{MAIA_NODE_URL\}"/u);
  assert.match(pairFlow, /- inputText: "\$\{MAIA_PAIR_CODE\}"/u);
  assert.match(pairFlow, /- waitForAnimationToEnd:/u);
});

void test("ShellBridge forwards captured originAckGeneration through answer, pair, and request", () => {
  const answer = swiftFunction(bridge, "answer");
  assert.match(
    answer,
    /case "shell_pair": return await pair\(parameters, ackGeneration: originAckGeneration\)/u,
  );
  assert.match(
    answer,
    /case "node_request":\s+return await request\(parameters, ackGeneration: originAckGeneration, relayAcks: relayAcks\)/u,
  );
  assert.match(
    swiftFunction(bridge, "pair"),
    /ackGeneration: UInt64[\s\S]*?await send\([\s\S]*?ackGeneration: ackGeneration\)/u,
  );
  assert.match(
    swiftFunction(bridge, "request"),
    /ackGeneration: UInt64[\s\S]*?let task = Task \{[\s\S]*?ackGeneration: ackGeneration,/u,
  );
  assert.match(
    swiftFunction(bridge, "advanceDocument"),
    /relayAckGeneration &\+= 1\s+relayAckOrigins\.removeAll\(\)/u,
  );
  assert.match(
    swiftFunction(bridge, "resetStreams"),
    /if notify \{\s+relayAckGeneration &\+= 1\s+relayAckOrigins\.removeAll\(\)/u,
  );
});

void test("ShellBridge send guards header emission before await and origin insertion after await", () => {
  const send = swiftFunction(bridge, "send");
  assert.match(
    send,
    /if let relayAcks, ackGeneration == relayAckGeneration, origin\.scheme == "http", origin\.host == "127\.0\.0\.1",\s+relayAckOrigins\.contains\(origin\.absoluteString\)\s+\{\s+request\.setValue\(relayAcks, forHTTPHeaderField: "x-maia-relay-ack"\)\s+\}[\s\S]*?try await session\.bytes\(for: request\)[\s\S]*?if ackGeneration == relayAckGeneration,\s+origin\.scheme == "http", origin\.host == "127\.0\.0\.1",\s+http\.value\(forHTTPHeaderField: "x-maia-relay-tap"\) == "1"\s+\{\s+relayAckOrigins\.insert\(origin\.absoluteString\)\s+\}/u,
  );
  assert.doesNotMatch(send, /let ackGeneration = relayAckGeneration/u);
  assert.equal([...bridge.matchAll(/relayAckOrigins\.insert\(/gu)].length, 1);
});

/** @param {string} root */
const writeStageFixture = (root) => {
  const flowDirectory = join(
    root,
    ".artifacts/maestro/iphone/pair-and-list-1/f",
  );
  ["takeScreenshot", "screenshots", "logs"].forEach((folder) => {
    mkdirSync(join(flowDirectory, folder), { recursive: true });
  });
  writeFileSync(join(flowDirectory, "takeScreenshot/pair-and-list.png"), "PNG");
  writeFileSync(
    join(flowDirectory, "screenshots/step-001-pair.png"),
    "FAILPNG",
  );
  writeFileSync(join(flowDirectory, "logs/maestro.log"), "MAIA_PAIR_CODE=fake");
  return flowDirectory;
};

void test("stage_artifacts copies only named takeScreenshot PNGs", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-stage-"));
  try {
    writeStageFixture(root);
    execFileSync("bash", ["-e", "-c", stageScriptOf()], { cwd: root });
    const staged = join(
      root,
      ".artifacts/maestro-upload/iphone/pair-and-list-1/f",
    );
    assert.equal(
      existsSync(join(staged, "takeScreenshot/pair-and-list.png")),
      true,
    );
    assert.equal(
      existsSync(join(staged, "screenshots/step-001-pair.png")),
      false,
    );
    assert.equal(existsSync(join(staged, "logs/maestro.log")), false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("stage_artifacts fails closed on MAIA_PAIR_CODE without printing matched secret bytes", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-stage-"));
  try {
    const flowDirectory = writeStageFixture(root);
    writeFileSync(
      join(flowDirectory, "takeScreenshot/pair-and-list.png"),
      "MAIA_PAIR_CODE=poison_secret_value",
    );
    const failed = spawnSync("bash", ["-e", "-c", stageScriptOf()], {
      cwd: root,
      encoding: "utf8",
    });
    assert.notEqual(failed.status, 0);
    assert.doesNotMatch(
      `${failed.stdout}${failed.stderr}`,
      /poison_secret_value/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("shell_badge_set clamps to the SDK's badge bound, propagates OS failures, and app.config.ts declares camera guard and scheme", () => {
  const badgeSource = readFileSync(join(SDK_SHELL, "badge.ts"), "utf8");
  const [, maxBadge] = /MAX_SHELL_BADGE_COUNT = (\d+)/u.exec(badgeSource) ?? [];
  assert.ok(maxBadge);
  assert.ok(bridge.includes(`maximumBadgeCount = ${maxBadge}`));
  assert.match(
    bridge,
    /try await UNUserNotificationCenter\.current\(\)\.setBadgeCount\(clamped\)[\s\S]*?catch \{\s+return \.failure\(\s+Refusal\(reason: "platform_unsupported"/u,
  );
  assert.match(podspec, /'UserNotifications'/u);
  assert.match(config, /\["NSCameraUsageDescription"\]:\s+"[^"]+"/u);
  assert.match(config, /scheme: "maia"/u);
});

void test("the one transport exception is local networking, never arbitrary loads", () => {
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

void test("an HTTPS origin follows the protocol's grammar, and a refused TLS handshake is unreachable", () => {
  const schema = readFileSync(
    join(
      CLIENT,
      "..",
      "..",
      "packages",
      "protocol",
      "src",
      "local-node",
      "effect-schema.ts",
    ),
    "utf8",
  );
  const [, protocol = ""] =
    /const HTTPS_ORIGIN =\s+\/(.+)\/u;/u.exec(schema) ?? [];
  const [, swift = ""] =
    /httpsOrigin = try! NSRegularExpression\(\s+pattern: "(.+)"\)/u.exec(
      bridge,
    ) ?? [];
  assert.ok(protocol && swift);
  assert.equal(swift.replaceAll("\\\\", "\\"), protocol.replaceAll("\\/", "/"));
  // ICU's `\d` admits every Unicode decimal digit: both sides spell ASCII.
  assert.doesNotMatch(protocol, /\\d/u);
  assert.match(
    swiftFunction(bridge, "send"),
    /\.secureConnectionFailed,[\s\S]*?\.serverCertificateUntrusted[\s\S]*?return \.failure\(Refusal\(reason: "node_unreachable"/u,
  );
});

void test("an origin check spans the whole text, fails closed on a port it cannot read, and the page pads its own safe areas", () => {
  const origins = swiftFunction(bridge, "nodeOrigin");
  // ICU's `$` matches before a final line break, so the match spans the text.
  assert.match(origins, /match\.range == whole,\s+!text\.hasSuffix\("\\n"\)/u);
  // A port the pattern captured but `Int` cannot read fails closed.
  assert.match(
    origins,
    /let port = Int\(text\[digits\]\),\s+port <= 65535, port != 443\s+else \{ return nil \}/u,
  );
  assert.match(origins, /text\[host\]\.count <= 253/u);
  // An HTTP origin has no path, not even `/`, as the protocol reads it.
  assert.match(origins, /parts\.path\.isEmpty, parts\.query == nil/u);
  // The page pads its own safe areas; the scroll view adds none.
  assert.match(
    readFileSync(
      join(CLIENT, "modules", "maia-shell", "ios", "MaiaShellView.swift"),
      "utf8",
    ),
    /webView\.scrollView\.contentInsetAdjustmentBehavior = \.never/u,
  );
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
    /if case \.failure\(let refusal\) = outcome, refusal\.pairingRefused, PairingStore\.forget\(pairing\) \{\s+endStreams \{ \$0 == node \}\s+\}/u,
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
  assert.match(
    store,
    /guard load\(id: id\) == pairing else \{ return false \}/u,
  );
});

void test("Maestro YAML flows never mix ${...} interpolation with extra braces", () => {
  const maestroDirectory = join(CLIENT, "maestro");
  const yamlFiles = readdirSync(maestroDirectory, {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".yaml"))
    .map((entry) => join(entry.parentPath, entry.name));
  assert.ok(yamlFiles.length > 0, "expected Maestro YAML flows");
  yamlFiles.forEach((file) => {
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, index) => {
        const trimmed = line.trim();
        if (trimmed.startsWith("#") || !trimmed.includes("${")) return;
        const stripped = trimmed.replaceAll(/\$\{[A-Z0-9_]+\}/gu, "");
        assert.doesNotMatch(
          stripped,
          /[{}]/u,
          `${file}:${String(index + 1)} mixes Maestro \${...} interpolation with extra braces`,
        );
      });
  });
});

/** What the pairing form shows after sending a code: it never pairs again. */
const SENT_PAIRING_SCREENS = [
  "Pairing code",
  "Pair",
  "Pairing…",
  "The shell did not answer the pairing in time.",
];

/** The SDK's validation alerts: the page refused the code before sending it. */
const PAIRING_VALIDATION_ALERTS = [
  "The Node address must be an HTTP origin on loopback or a private IPv4 address, or an HTTPS origin on a DNS name.",
  "A pairing code has 43 letters, digits, - or _.",
];

void test("home Maestro flow pairs again only when a validation alert proves the single-use code was never sent", () => {
  const flow = readFileSync(
    join(CLIENT, "maestro", "subflows", "home.yaml"),
    "utf8",
  );
  const afterFirstPair = flow.slice(flow.indexOf("runFlow: pair.yaml"));
  // Maestro matches a pattern against an element's whole text.
  const retries = [
    ...afterFirstPair.matchAll(
      /when:\n\s+visible: "([^"]+)"\n\s+commands:\n\s+- launchApp/gu,
    ),
  ].map((match) => new RegExp(`^(?:${match[1] ?? ""})$`, "u"));
  assert.equal(retries.length, 1, "expected one relaunch retry after Pair");
  const [retry] = retries;
  SENT_PAIRING_SCREENS.forEach((screen) => {
    assert.doesNotMatch(screen, retry, `"${screen}" must not pair again`);
  });
  PAIRING_VALIDATION_ALERTS.forEach((alert) => {
    assert.match(alert, retry, "a validation alert retries the pairing");
  });
  assert.match(
    afterFirstPair,
    /timeout: 60000\n\s+optional: true/u,
    "expected a 60 s wait for Sessions after Pair",
  );
});

/** What would put a value, UI text or a picture in the public job log. */
const SEND_STATE_FORBIDDEN =
  /MAIA_|takeScreenshot|inputText|evalScript|runScript|copyTextFrom/u;
/** The send-state fields: the subflow prints these and no other text. */
const SEND_STATE_FIELDS = [
  "Send or Steer button present",
  "Send or Steer button enabled",
  "Message field present",
  "keyboard shown",
  "Inbox button present",
];

/**
 * Where send-message.yaml runs the send-state subflow for a moment.
 * @param {string} flow - The flow's text.
 * @param {string} at - The SEND_STATE_AT value.
 * @returns {number} The offset, or -1.
 */
const sendStateAt = (flow, at) =>
  flow.indexOf(
    `file: subflows/send-state.yaml\n    env:\n      SEND_STATE_AT: ${at}`,
  );

void test("send-message Maestro flow logs fixed send-state fields after input and right before the Send tap, and no UI text", () => {
  const flow = readFileSync(
    join(CLIENT, "maestro", "send-message.yaml"),
    "utf8",
  );
  const state = (/** @type {string} */ at) => sendStateAt(flow, at);
  const input = flow.indexOf('- inputText: "${MAIA_SEND_TEXT}"');
  const hide = flow.indexOf("- hideKeyboard");
  const tap = flow.indexOf('- tapOn: "Send message|Steer the running turn"');
  assert.ok(input < state("after-input") && state("after-input") < hide);
  assert.ok(hide < state("before-tap") && state("before-tap") < tap);
  assert.doesNotMatch(
    flow.slice(state("before-tap"), tap),
    /\n- (?!tapOn)/u,
    "nothing runs between the before-tap fields and the tap",
  );
  const subflow = readFileSync(
    join(CLIENT, "maestro", "subflows", "send-state.yaml"),
    "utf8",
  );
  const labels = [...subflow.matchAll(/label: "([^"]*)"/gu)].map(
    (match) => match[1],
  );
  assert.deepEqual(
    labels,
    SEND_STATE_FIELDS.map((field) => `send state \${SEND_STATE_AT}: ${field}`),
  );
  assert.doesNotMatch(subflow, SEND_STATE_FORBIDDEN);
  // The top bar's bell, which stays when a panel replaces the centre; its
  // label is "Inbox" or "Inbox, <n> unread" (topbar/notifications.ts).
  assert.match(subflow, /visible: "Inbox\(, \[0-9\]\+ unread\)\?"/u);
});

void test("maestro-node.mjs probes the Node directly each minute and appends the host reading to the relay line", () => {
  const script = readFileSync(
    join(CLIENT, "scripts", "maestro-node.mjs"),
    "utf8",
  );
  assert.match(
    script,
    /hostReading\(\s*\(options\) => seeded\.node\.client\.status\(options\)[^]*?fenceCauseOf\(seeded\.node\.root\)/u,
    "the probe goes to the Node, not through the relay tap",
  );
  assert.match(
    script,
    /relay at \$\{String\(seconds\)\}s \(\$\{relay\.summary\}\) \$\{host\} fence=\$\{cause\}/u,
  );
  assert.match(
    script,
    /if \(state\.stopped \|\| state\.nodeExited\) return;\s*process\.stdout\.write\(\s*`maestro-node\.mjs: relay at[^`]*`,\s*\);\s*\}\)\s*\.catch\(Boolean\)\s*\.finally\(/u,
    "no line after the Node stops, and no unhandled rejection",
  );
});

void test("maestro-node.mjs stops a Node seeded during a signal, runs no flow after it and keeps the signal's exit code", () => {
  const script = readFileSync(
    join(CLIENT, "scripts", "maestro-node.mjs"),
    "utf8",
  );
  assert.match(
    script,
    /if \(!state\.seeded\) return Promise\.resolve\(\);\s*return \(state\.stopped \?\?=/u,
    "a stop before seeding is not cached, so the finally stops the seeded Node",
  );
  const guard = script.indexOf("state.signaled ? undefined : state.seeded");
  assert.ok(
    guard >= 0 && guard < script.indexOf("setInterval("),
    "no heartbeat or flow after a signal during seeding",
  );
  assert.match(
    script,
    /if \(!state\.signaled\) \{\s*\(failed \? process\.stderr : process\.stdout\)\.write\([^]*?process\.exitCode = failed \? 1 : status;\s*\}/u,
    "a child exiting after a signal prints no second summary and keeps 130 or 143",
  );
});

void test("maestro-node.mjs ends the heartbeat when the seeded Node exits on its own", () => {
  const script = readFileSync(
    join(CLIENT, "scripts", "maestro-node.mjs"),
    "utf8",
  );
  assert.match(
    script,
    /harness\.watchExit\(\s*\(\) => seeded\.node\.exited\(\),\s*\(\) => \{\s*state\.nodeExited = true;\s*clearInterval\(state\.heartbeat\);\s*if \(state\.stopped\) return;[^]*?seeded Node exited at \$\{String\(seconds\)\}s/u,
    "an exit with the flows still running stops the probes and prints one fixed line",
  );
});

/**
 * A process that registers its SIGTERM handler the way maestro-node.mjs does,
 * makes a folder with the real temporary-directory helper while it seeds, as
 * startNode makes its roots, and takes 200 ms to stop, as a Node does.
 * @param {string} registration `on` or `once`
 */
const signalFixtureOf = (registration) =>
  [
    `import { makeTemporaryDirectory } from ${JSON.stringify(
      pathToFileURL(
        join(CLIENT, "..", "..", "scripts", "lib", "temporary-directory.mjs"),
      ).href,
    )};`,
    "const seeding = setTimeout(Boolean, 10_000);",
    `process.${registration}("SIGTERM", () => {`,
    "  clearTimeout(seeding);",
    "  setTimeout(() => {",
    "    process.stdout.write('stopped\\n');",
    "    process.exitCode = 143;",
    "  }, 200);",
    "});",
    `const folder = makeTemporaryDirectory(${JSON.stringify(join(tmpdir(), "m-signal-"))});`,
    "process.stdout.write(`ready ${folder.path}\\n`);",
  ].join("\n");

/**
 * Runs `fixture`, sends SIGTERM once it first writes, and reads how it ended.
 * @param {string} fixture
 */
const terminatedRun = async (fixture) => {
  const child = spawn(
    process.execPath,
    ["--input-type=module", "--eval", fixture],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  /** @type {string[]} */
  const chunks = [];
  child.stdout.on("data", (chunk) => {
    chunks.push(String(chunk));
    if (chunks.length === 1) child.kill("SIGTERM");
  });
  const [code, signal] = await once(child, "exit");
  return { code, output: chunks.join(""), signal: signal ?? "none" };
};

void test("maestro-node.mjs holds its SIGTERM handler until its stop ends, with the real temporary-directory handler armed during seeding", async () => {
  const script = readFileSync(
    join(CLIENT, "scripts", "maestro-node.mjs"),
    "utf8",
  );
  const registration = /process\.(on|once)\("SIGTERM", onSignal\);/u.exec(
    script,
  )?.[1];
  assert.ok(registration, "maestro-node.mjs registers its SIGTERM handler");
  assert.match(
    script,
    /\} finally \{\s*await stopAll\(\);\s*process\.off\("SIGINT", onSignal\);\s*process\.off\("SIGTERM", onSignal\);\s*\}/u,
    "the handler stays until the last stop ends",
  );
  const { code, output, signal } = await terminatedRun(
    signalFixtureOf(registration),
  );
  const folder = /ready (\S+)/u.exec(output)?.[1];
  assert.ok(folder, "the fixture made its folder before the signal");
  assert.deepEqual(
    { code, signal, stopped: output.includes("stopped") },
    { code: 143, signal: "none", stopped: true },
    "the stop ends and sets 143 before the process exits",
  );
  assert.equal(existsSync(folder), false, "the folder is removed");
});

void test("open-session Maestro flow targets the Workspace Home row and excludes the sidebar Machine Health card", () => {
  const flow = readFileSync(
    join(CLIENT, "maestro", "open-session.yaml"),
    "utf8",
  );
  const match = /- tapOn: "([^"]+)"/u.exec(flow);
  assert.ok(match?.[1], "open-session.yaml must have a quoted tapOn selector");
  const pattern = new RegExp(
    `^${match[1].replace("${MAIA_SESSION_TITLE}", "Mobile stream check")}$`,
    "u",
  );
  assert.match("Mobile stream check just now", pattern);
  assert.match("Mobile stream check 5m ago", pattern);
  assert.match("Mobile stream check 12m ago Codex CLI", pattern);
  assert.match("Mobile stream check 12/09/2026 Codex CLI", pattern);
  assert.doesNotMatch("Mobile stream check", pattern);
  assert.doesNotMatch("Mobile stream check CPU 0% · RAM 0.0 GiB", pattern);
});

void test("a web content process that dies reloads the page within a bound", () => {
  assert.match(view, /func webViewWebContentProcessDidTerminate\(/u);
  assert.match(view, /reloadsPerMinute = \d+/u);
  assert.match(view, /ProcessInfo\.processInfo\.systemUptime/u);
  assert.doesNotMatch(
    view,
    /Date\(\)/u,
    "the window runs on the monotonic clock",
  );
});

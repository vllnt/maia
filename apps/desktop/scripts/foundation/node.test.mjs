import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import {
  desktopRoot,
  objectValue,
  readJsonObject,
  readTauriSource,
  stringValue,
  tauriRoot,
} from "./testing/fixture.mjs";

void test("reaches a remote Node only through the system ssh with the SDK's options", () => {
  const remote = readTauriSource("src/node/node_remote.rs");
  assert.deepEqual(
    [...remote.matchAll(/Command::new\(([^)]*)\)/gu)].map((match) => match[1]),
    ["&self.ssh_program"],
  );
  assert.match(remote, /const SSH_PROGRAM: &str = "\/usr\/bin\/ssh";/u);
  assert.deepEqual(
    [
      "BatchMode=yes",
      "ForwardAgent=no",
      "ClearAllForwardings=yes",
      "ControlMaster=no",
      "SendEnv=-*",
    ].filter((option) => !remote.includes(`"${option}"`)),
    [],
  );
  assert.match(
    remote,
    /"-T"\.to_owned\(\),\s*"--"\.to_owned\(\),\s*self\.host\.clone\(\)/u,
  );
});

void test("a new page or a closed window releases what the page before it held", () => {
  const entry = readTauriSource("src/lib.rs");
  assert.match(
    entry,
    /\.on_page_load\(\|webview, payload\| \{\s*if payload\.event\(\) == tauri::webview::PageLoadEvent::Started \{\s*renderer_gone\(webview\);\s*\}\s*\}\)/u,
  );
  assert.match(
    entry,
    /\.on_window_event\(\|window, event\| \{\s*if let tauri::WindowEvent::Destroyed = event \{\s*renderer_gone\(window\);\s*\}\s*\}\)/u,
  );
  const release = entry.slice(entry.indexOf("fn renderer_gone<"));
  const calls = [
    /voice::dictation_bridge::renderer_gone\(\);/u,
    /\.state::<observation::observation_bridge::ObservationRegistry>\(\)\s*\.cancel_all\(\);/u,
    /\.state::<observation::session_attach::AttachRegistry>\(\)\s*\.cancel_all\(\);/u,
  ];
  assert.deepEqual(
    calls.filter((call) => !call.test(release)),
    [],
  );
  assert.equal(entry.match(/renderer_gone\((?:webview|window)\)/gu)?.length, 2);
});

void test("starts only the configured or installed maia-node, and sets up only through the Node's own commands", () => {
  const lifecycle = readTauriSource("src/node/node_lifecycle.rs");
  // Exclude subprocess fixtures behind Rust's test configuration.
  const testBoundary = lifecycle.indexOf(
    "#[cfg(all(test, unix))]\nmod tests {",
  );
  assert.notEqual(testBoundary, -1);
  const production = lifecycle.slice(0, testBoundary);
  assert.deepEqual(
    [...production.matchAll(/Command::new\(([^)]*)\)/gu)].map(
      (match) => match[1],
    ),
    ["executable", "executable"],
  );
  assert.match(lifecycle, /\.args\(\["--desktop", "--profile", profile\]\)/u);
  // The capability check reads the service state and changes nothing (D-395).
  assert.match(
    production,
    /\["service", "show", "--profile", profile, "--json"\]\.map\(OsString::from\)/u,
  );
  assert.doesNotMatch(production, /"start"|"uninstall"/u);
  assert.doesNotMatch(lifecycle, /launchctl|LaunchAgent|systemctl/u);
});

/** The lines of `src/node/node_setup.rs` before its tests. */
const setupProduction = () => {
  const setup = readTauriSource("src/node/node_setup.rs");
  return setup.slice(0, setup.indexOf("#[cfg(test)]\nmod tests {"));
};

void test("sets up the bundled Node through the Node's own commands, with --yes (owner, 3 Dec)", () => {
  const lifecycle = readTauriSource("src/node/node_lifecycle.rs");
  const steps = [
    ...lifecycle.matchAll(/service_step\([^,]+, "([a-z]+)"/gu),
  ].map((match) => match[1]);
  assert.deepEqual([...new Set(steps)], ["install", "remove"]);
  const setup = setupProduction();
  assert.doesNotMatch(setup, /Command::new|std::fs::(?:write|rename|remove)/u);
  assert.match(setup, /"release", "install", &bundle\.version, "--from"/u);
  assert.match(
    setup,
    /"release",\s*"use",\s*&bundle\.version,\s*"--profile",\s*profile,\s*"--yes"/u,
  );
  assert.match(
    setup,
    /"service", step, "--profile", profile, "--yes", "--json"/u,
  );
  assert.doesNotMatch(setup, /launchctl|LaunchAgent|systemctl/u);
});

void test("only tests and development builds read the descriptor-path override", () => {
  const bridge = readTauriSource("src/node/node_bridge.rs");
  const production = bridge.slice(
    0,
    bridge.indexOf("#[cfg(test)]\nmod tests {"),
  );
  assert.equal(
    [...production.matchAll(/MAIA_DESKTOP_NODE_DESCRIPTOR_PATH"\)/gu)].length,
    1,
  );
  assert.match(
    production,
    /#\[cfg\(any\(test, feature = "dev-node-executable"\)\)\]\s*fn descriptor_path_override\(\) -> Option<PathBuf> \{\s*env::var_os\("MAIA_DESKTOP_NODE_DESCRIPTOR_PATH"\)/u,
  );
  assert.match(
    production,
    /#\[cfg\(not\(any\(test, feature = "dev-node-executable"\)\)\)\]\s*fn descriptor_path_override\(\) -> Option<PathBuf> \{\s*None\s*\}/u,
  );
});

void test("only development builds read the Node-executable override", () => {
  const lifecycle = readTauriSource("src/node/node_lifecycle.rs");
  const production = lifecycle.slice(
    0,
    lifecycle.indexOf("#[cfg(all(test, unix))]\nmod tests {"),
  );
  assert.equal(
    [...production.matchAll(/MAIA_DESKTOP_NODE_EXECUTABLE"\)/gu)].length,
    1,
  );
  assert.match(
    production,
    /#\[cfg\(feature = "dev-node-executable"\)\]\s*fn development_executable\(\) -> Option<PathBuf> \{\s*std::env::var_os\("MAIA_DESKTOP_NODE_EXECUTABLE"\)/u,
  );
  assert.match(
    production,
    /#\[cfg\(not\(feature = "dev-node-executable"\)\)\]\s*fn development_executable\(\) -> Option<PathBuf> \{\s*None\s*\}/u,
  );
  const cargo = readFileSync(resolve(tauriRoot, "Cargo.toml"), "utf8");
  assert.match(cargo, /^dev-node-executable = \[\]$/mu);
  assert.doesNotMatch(cargo, /^default = /mu);
  const scripts = objectValue(
    readJsonObject(resolve(desktopRoot, "package.json")).scripts,
  );
  Object.entries(scripts)
    .filter(([name]) => name !== "dev")
    .forEach(([, command]) => {
      assert.doesNotMatch(stringValue(command), /dev-node-executable/u);
    });
});

void test("Desktop compiles the sync timing probe only into a dev-sync-probe build", () => {
  const shell = readTauriSource("src/shell/mod.rs");
  assert.match(
    shell,
    /#\[cfg\(all\(feature = "dev-sync-probe", target_os = "macos"\)\)\]\s*pub\(crate\) mod sync_probe;/u,
  );
  const cargo = readFileSync(resolve(tauriRoot, "Cargo.toml"), "utf8");
  assert.match(cargo, /^dev-sync-probe = \[\]$/mu);
  const scripts = objectValue(
    readJsonObject(resolve(desktopRoot, "package.json")).scripts,
  );
  Object.values(scripts).forEach((command) => {
    assert.doesNotMatch(stringValue(command), /dev-sync-probe/u);
  });
});

void test("only a dev-sync-probe build reads the ssh override", () => {
  const remote = readTauriSource("src/node/node_remote.rs");
  const production = remote.slice(
    0,
    remote.indexOf("#[cfg(test)]\nmod tests {"),
  );
  assert.equal(
    [...production.matchAll(/MAIA_DESKTOP_SYNC_SSH"\)/gu)].length,
    1,
  );
  assert.match(
    production,
    /#\[cfg\(all\(feature = "dev-sync-probe", target_os = "macos"\)\)\]\s*fn ssh_program\(\) -> PathBuf \{\s*std::env::var_os\("MAIA_DESKTOP_SYNC_SSH"\)/u,
  );
  assert.match(
    production,
    /#\[cfg\(not\(all\(feature = "dev-sync-probe", target_os = "macos"\)\)\)\]\s*fn ssh_program\(\) -> PathBuf \{\s*PathBuf::from\(SSH_PROGRAM\)\s*\}/u,
  );
});

void test("Desktop reads the voice credential from the login store only", () => {
  const voice = readTauriSource("src/voice/voice_bridge.rs");
  const production = voice.slice(0, voice.indexOf("#[cfg(test)]"));
  assert.deepEqual(
    [...production.matchAll(/env::var_os\("([A-Z_]+)"\)/gu)].map(
      (match) => match[1],
    ),
    ["MAIA_HOME", "HOME"],
  );
  assert.doesNotMatch(production, /API_KEY/u);
});

import assert from "node:assert/strict";
import test from "node:test";

import { MaiaConfigError, parseMaiaConfig } from "./config.js";
import { normalizePanelOrigin } from "./panel-origin.js";

const FILE = "/srv/maia/config.toml";

void test("normalizes one https origin to the form a browser sends", () => {
  const cases: readonly (readonly [string, string])[] = [
    ["https://panel.example.internal", "https://panel.example.internal"],
    ["https://panel.example.internal/", "https://panel.example.internal"],
    [
      "https://panel.example.internal:8443",
      "https://panel.example.internal:8443",
    ],
    ["https://panel.example.internal:443", "https://panel.example.internal"],
    ["https://Panel.Example.Internal", "https://panel.example.internal"],
    ["https://panel.example.internal.", "https://panel.example.internal."],
    ["https://[::1]:8443/", "https://[::1]:8443"],
  ];
  cases.forEach(([text, origin]) => {
    assert.equal(normalizePanelOrigin(text), origin, text);
  });
});

void test("refuses what is not one https origin", () => {
  [
    "",
    "panel.example.internal",
    "//panel.example.internal",
    "http://panel.example.internal",
    "HTTP://panel.example.internal",
    "wss://panel.example.internal",
    "https://",
    "https:///",
    "https://:443",
    "https://panel.example.internal:70000",
    "https://panel.example.internal:port",
    "https://user@panel.example.internal",
    "https://user:secret@panel.example.internal",
    "https://panel.example.internal/panel/",
    "https://panel.example.internal//",
    "https://panel.example.internal/?",
    "https://panel.example.internal?",
    "https://panel.example.internal?next=1",
    "https://panel.example.internal#",
    "https://panel.example.internal/#code",
    "https://panel.example.internal\\",
    "https://panel.example.internal\\panel",
    "https://panel.example.internal ",
    " https://panel.example.internal",
    "https://panel.example.internal\n",
    // The pattern stops a control character the URL parser would strip or
    // reject: the Node compares what the pattern admits, not what it hides.
    "https://panel.example.internal\u0000",
    "https://panel.example.internal\u0001",
    "https://panel.example.internal\u001F",
    "https://panel.example.internal\u007F",
    "https://panel\u0000.example.internal",
    "https://panel .example.internal",
    "https://panel.example.internal https://other.example.internal",
  ].forEach((text) => {
    assert.equal(normalizePanelOrigin(text), undefined, JSON.stringify(text));
  });
});

void test("config.toml fails a node.panel_origin that is not one https origin, naming the key and never the value", () => {
  const refused = (value: string) => {
    try {
      parseMaiaConfig({
        file: FILE,
        text: `[node]\npanel_origin = "${value}"\n`,
      });
    } catch (error) {
      if (error instanceof MaiaConfigError) return error;
      throw error;
    }
    return assert.fail(`the config accepted ${value}`);
  };
  const error = refused("https://owner:secret@panel.example.internal/x");
  assert.equal(
    error.message,
    `${FILE}:2: node.panel_origin: Expected one https origin, as \`https://host\` or \`https://host:port\`, with no user, path, query or fragment`,
  );
  assert.doesNotMatch(error.message, /secret|owner/u);
  // A TOML escape puts a control character in the value, which the decoder refuses.
  assert.match(
    refused("https://panel.example.internal\\u0001").message,
    /node\.panel_origin: Expected one https origin/u,
  );
  assert.equal(
    parseMaiaConfig({ file: FILE, text: "[node]\n" }).node.panelOrigin,
    undefined,
  );
});

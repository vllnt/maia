import assert from "node:assert/strict";
import test from "node:test";

import { normalizePanelOrigin } from "./panel-origin.js";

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

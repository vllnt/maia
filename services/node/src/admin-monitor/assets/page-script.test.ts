import { Script } from "node:vm";

import { expect, it } from "vitest";

import { applicationJavascript } from "./page-script.js";

it("is a strict classic script that compiles without running", () => {
  expect(applicationJavascript.startsWith('"use strict";')).toBe(true);
  expect(() => new Script(applicationJavascript)).not.toThrow();
});

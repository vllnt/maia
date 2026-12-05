import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CommandChip, commandLineOf } from "./chip";

const NAMES: ReadonlySet<string> = new Set(["compact", "deploy-docs"]);

describe("commandLineOf", () => {
  it("reads a declared command and the rest of the text, as the Node reads it", () => {
    expect(commandLineOf("/compact keep the tests", NAMES)).toEqual({
      name: "compact",
      rest: "keep the tests",
    });
    expect(commandLineOf("  /Compact", NAMES)).toEqual({
      name: "compact",
      rest: "",
    });
    expect(commandLineOf("/deploy-docs", NAMES)?.name).toBe("deploy-docs");
  });

  it("leaves any other text as typed", () => {
    expect(commandLineOf("/login", NAMES)).toBeUndefined();
    expect(commandLineOf("please /compact", NAMES)).toBeUndefined();
    expect(
      commandLineOf("<command-name>/compact</command-name>", NAMES),
    ).toBeUndefined();
    expect(commandLineOf("/compact")).toBeUndefined();
    expect(commandLineOf("/compact", new Set())).toBeUndefined();
  });
});

describe("CommandChip", () => {
  it("shows the name as a small mono chip", () => {
    expect(renderToStaticMarkup(<CommandChip name="compact" />)).toMatch(
      /<code class="[^"]*font-mono[^"]*">\/compact<\/code>/u,
    );
  });
});

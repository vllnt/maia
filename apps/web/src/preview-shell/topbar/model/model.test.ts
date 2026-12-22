import { describe, expect, it } from "vitest";

import { aboutLines } from "./model";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const NODE_COMMIT = "fedcba9876543210fedcba9876543210fedcba98";

describe("the rows About shows of the running build", () => {
  it("names the channel, the app's version and build, and the Node's", () => {
    expect(
      aboutLines("nightly", {
        app: { commit: COMMIT, version: "0.1.0-canary.195" },
        node: { commit: NODE_COMMIT, version: "0.1.0-canary.195" },
      }),
    ).toEqual([
      { label: "Channel", value: "Nightly" },
      { label: "App version", value: "0.1.0-canary.195" },
      { label: "App build", value: "0123456" },
      { label: "Node version", value: "0.1.0-canary.195" },
      { label: "Node build", value: "fedcba9" },
    ]);
  });

  it("has no app rows in a browser and no Node rows before the Node answers", () => {
    expect(aboutLines("stable", {})).toEqual([
      { label: "Channel", value: "Stable" },
    ]);
  });

  it("says a part did not report a fact rather than inventing one", () => {
    expect(aboutLines("dev", { app: {}, node: { version: "0.1.0" } })).toEqual([
      { label: "Channel", value: "Dev" },
      { label: "App version", value: "Not reported" },
      { label: "App build", value: "Not reported" },
      { label: "Node version", value: "0.1.0" },
      { label: "Node build", value: "Not reported" },
    ]);
  });
});

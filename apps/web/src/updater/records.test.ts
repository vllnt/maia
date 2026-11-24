import type { NodeUpdateShowResult } from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import { currentVersion, recordsOf } from "./records";

const show = (
  fields: Partial<NodeUpdateShowResult> = {},
): NodeUpdateShowResult => ({
  method: "node.update.show",
  nodes: [],
  paused: false,
  revision: "1",
  ...fields,
});

describe("the records of an updater answer", () => {
  it("gives each Node its record with the updater's pause and reason", () => {
    expect(
      recordsOf(
        show({
          nodes: [
            { name: "here", version: "0.4.0" },
            { name: "there", watching: "0.4.0" },
          ],
          paused: true,
          reason: "release freeze",
        }),
      ),
    ).toStrictEqual([
      {
        name: "here",
        paused: true,
        pauseReason: "release freeze",
        state: "recorded",
        version: "0.4.0",
      },
      {
        name: "there",
        paused: true,
        pauseReason: "release freeze",
        state: "recorded",
        watching: "0.4.0",
      },
    ]);
  });

  it("leaves the reason out when no pause gave one", () => {
    const [node] = recordsOf(show({ nodes: [{ name: "here" }] }));
    expect(node).toStrictEqual({
      name: "here",
      paused: false,
      state: "recorded",
    });
  });

  it("lists nothing for an updater that holds no Node", () => {
    expect(recordsOf(show())).toStrictEqual([]);
  });
});

describe("the version the sidebar shows", () => {
  it("is the version of the one record the updater lists", () => {
    expect(currentVersion([{ name: "here", version: "0.4.0" }])).toBe("0.4.0");
  });

  it("is none when that record has no version", () => {
    expect(currentVersion([{ name: "here" }])).toBeUndefined();
  });

  it("is none when the updater lists no Node or more than one, because a name proves nothing", () => {
    expect(currentVersion([])).toBeUndefined();
    expect(
      currentVersion([
        { name: "here", version: "0.4.0" },
        { name: "there", version: "0.3.0" },
      ]),
    ).toBeUndefined();
  });
});

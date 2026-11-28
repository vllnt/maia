import { Result } from "effect";
import { describe, expect, it } from "vitest";

import {
  type ClientConfig,
  decodeConfig,
  DEFAULT_CONFIG,
  needsOf,
  type Widget,
} from "./schema";

const widget: Widget = {
  data: { source: "sessions", status: ["running"] },
  id: "sessions-running",
  size: { desktop: "tile", phone: "line", tablet: "tile" },
  slot: "rail",
  title: "Running Sessions",
  view: { kind: "list", max: 5 },
};

const custom: ClientConfig = {
  layout: {
    rail: {
      hidden: ["routines"],
      sections: ["agents", "inbox", "goals", "routines"],
      width: 320,
    },
  },
  theme: {
    density: "compact",
    font: "sans",
    radius: "round",
    status: { running: "blue" },
  },
  version: 1,
  widgets: [widget],
};

/** The default with one part replaced by a value from outside the app. */
const withPart = (part: Record<string, unknown>): unknown => ({
  ...DEFAULT_CONFIG,
  ...part,
});

const refusalOf = (input: unknown): string | undefined => {
  const decoded = decodeConfig(input);
  return Result.isFailure(decoded) ? decoded.failure : undefined;
};

describe("a person's interface document", () => {
  it("accepts the default and a customised document as they are", () => {
    expect(decodeConfig(DEFAULT_CONFIG)).toStrictEqual(
      Result.succeed(DEFAULT_CONFIG),
    );
    expect(decodeConfig(custom)).toStrictEqual(Result.succeed(custom));
  });

  it("starts black and white: no status colour changed, no widget, every rail row shown", () => {
    expect(DEFAULT_CONFIG.theme.status).toStrictEqual({});
    expect(DEFAULT_CONFIG.widgets).toStrictEqual([]);
    expect(DEFAULT_CONFIG.layout.rail.hidden).toStrictEqual([]);
  });

  it.each([
    ["another version", withPart({ version: 2 })],
    ["a missing part", { theme: DEFAULT_CONFIG.theme, version: 1 }],
    ["not an object", "compact"],
    [
      "a density the app does not have",
      withPart({ theme: { ...DEFAULT_CONFIG.theme, density: "tiny" } }),
    ],
    [
      "a rail width past the pane's limit",
      withPart({
        layout: {
          rail: {
            hidden: [],
            sections: DEFAULT_CONFIG.layout.rail.sections,
            width: 4000,
          },
        },
      }),
    ],
    [
      "a rail width that is not a whole number",
      withPart({
        layout: {
          rail: {
            hidden: [],
            sections: DEFAULT_CONFIG.layout.rail.sections,
            width: 250.5,
          },
        },
      }),
    ],
    [
      "a rail section listed twice",
      withPart({
        layout: {
          rail: { hidden: [], sections: ["inbox", "inbox", "goals", "agents"] },
        },
      }),
    ],
    [
      "a rail section left out of the order",
      withPart({
        layout: { rail: { hidden: [], sections: ["inbox", "goals"] } },
      }),
    ],
    [
      "a list longer than 20 rows",
      withPart({ widgets: [{ ...widget, view: { kind: "list", max: 500 } }] }),
    ],
    [
      "more than 12 widgets",
      withPart({
        widgets: Array.from({ length: 13 }, (_, at) => ({
          ...widget,
          id: `w${at}`,
        })),
      }),
    ],
  ])("refuses %s", (_name, input) => {
    expect(refusalOf(input)).toBeTypeOf("string");
  });

  it.each([
    [
      "a colour written as CSS instead of a hue name",
      withPart({
        theme: {
          ...DEFAULT_CONFIG.theme,
          status: { running: "red; background: url(https://example.test/x)" },
        },
      }),
    ],
    [
      "a raw colour value",
      withPart({
        theme: { ...DEFAULT_CONFIG.theme, status: { running: "#ff0000" } },
      }),
    ],
    [
      "a key the schema does not know, such as a style sheet",
      withPart({
        theme: { ...DEFAULT_CONFIG.theme, css: "body{display:none}" },
      }),
    ],
    [
      "a widget that names an operation instead of a source",
      withPart({
        widgets: [
          {
            ...widget,
            data: { operation: "session.delete", source: "sessions" },
          },
        ],
      }),
    ],
    [
      "a widget source the registry does not have",
      withPart({ widgets: [{ ...widget, data: { source: "secrets" } }] }),
    ],
    [
      "a widget title with markup",
      withPart({
        widgets: [{ ...widget, title: "<img src=x onerror=alert(1)>" }],
      }),
    ],
    [
      "a widget in a slot the shell does not have",
      withPart({ widgets: [{ ...widget, slot: "body" }] }),
    ],
    [
      "hiding the way to Settings",
      withPart({
        layout: {
          rail: {
            hidden: ["settings"],
            sections: DEFAULT_CONFIG.layout.rail.sections,
          },
        },
      }),
    ],
    [
      "hiding New Session",
      withPart({
        layout: {
          rail: {
            hidden: ["new-session"],
            sections: DEFAULT_CONFIG.layout.rail.sections,
          },
        },
      }),
    ],
  ])("refuses the unsafe value: %s", (_name, input) => {
    expect(refusalOf(input)).toBeTypeOf("string");
  });

  it("refuses a status that would look like a failure, naming both", () => {
    expect(
      refusalOf(
        withPart({
          theme: { ...DEFAULT_CONFIG.theme, status: { running: "red" } },
        }),
      ),
    ).toBe('status "running" cannot share the hue of "failed" (red)');
  });

  it("lets two quiet statuses share a hue: running may be blue like unread", () => {
    expect(
      refusalOf(
        withPart({
          theme: { ...DEFAULT_CONFIG.theme, status: { running: "blue" } },
        }),
      ),
    ).toBeUndefined();
  });

  it("refuses two widgets with one name", () => {
    expect(refusalOf(withPart({ widgets: [widget, widget] }))).toBe(
      'two widgets are named "sessions-running"',
    );
  });

  it("derives the reads a widget needs from the registry, never from the document", () => {
    expect(needsOf(widget)).toStrictEqual(["session.list"]);
  });
});

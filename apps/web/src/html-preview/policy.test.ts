import { describe, expect, it } from "vitest";

import {
  FRAME_HEADERS,
  FRAME_META_POLICY,
  FRAME_PATH,
  FRAME_POLICY,
  FRAME_SANDBOX,
  WINDOW_PATH,
} from "./policy";

const rulesOf = (policy: string) =>
  new Map(
    policy.split("; ").map((rule) => {
      const [name = "", ...sources] = rule.split(" ");
      return [name, sources.join(" ")] as const;
    }),
  );

describe("the preview frame's sandbox", () => {
  it("allows scripts and nothing else", () => {
    expect(FRAME_SANDBOX).toBe("allow-scripts");
    expect(rulesOf(FRAME_POLICY).get("sandbox")).toBe("allow-scripts");
  });
});

describe("the frame document's policy", () => {
  const rules = rulesOf(FRAME_POLICY);

  it("lets no request leave the frame", () => {
    expect(rules.get("default-src")).toBe("'none'");
    expect(rules.get("connect-src")).toBe("'none'");
    expect(rules.get("frame-src")).toBe("'none'");
    expect(rules.get("form-action")).toBe("'none'");
    expect(rules.get("base-uri")).toBe("'none'");
  });

  it("runs inline scripts only: no remote script, no eval", () => {
    expect(rules.get("script-src")).toBe("'unsafe-inline'");
    expect(rules.get("style-src")).toBe("'unsafe-inline'");
  });

  it("names no host and no scheme that reaches the network", () => {
    expect(FRAME_POLICY).not.toMatch(/https?:|wss?:|\*/u);
    expect(
      [...rules].filter(([, sources]) => sources.includes("'self'")),
    ).toEqual([["frame-ancestors", "'self'"]]);
  });

  it("repeats the content rules in the document, without the two a meta cannot carry", () => {
    const meta = rulesOf(FRAME_META_POLICY);
    expect(meta.has("sandbox")).toBe(false);
    expect(meta.has("frame-ancestors")).toBe(false);
    expect(Object.fromEntries(meta)).toEqual(
      Object.fromEntries(
        [...rules].filter(
          ([name]) => name !== "sandbox" && name !== "frame-ancestors",
        ),
      ),
    );
  });
});

describe("the frame document's headers", () => {
  it("swap the policy, the framing and the opener group of every other route", () => {
    expect(FRAME_HEADERS).toEqual([
      { key: "Content-Security-Policy", value: FRAME_POLICY },
      { key: "Cross-Origin-Opener-Policy", value: "unsafe-none" },
      { key: "X-Frame-Options", value: "SAMEORIGIN" },
    ]);
  });

  it("belong to one fixed path under the preview page's", () => {
    expect(WINDOW_PATH).toBe("/html-preview");
    expect(FRAME_PATH).toBe("/html-preview/frame.html");
  });
});

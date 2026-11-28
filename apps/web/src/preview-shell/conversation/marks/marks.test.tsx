import { EXECUTOR_IDS } from "@maiaos/protocol/executor";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ExecutorMark, type HeaderMark, HeaderTile, MachineDot } from "./index";

const html = (mark: HeaderMark) =>
  renderToStaticMarkup(<HeaderTile mark={mark} />);

describe("ExecutorMark", () => {
  const shapes = (["alpha", "beta", "gamma"] as const).map((kind) =>
    renderToStaticMarkup(<ExecutorMark kind={kind} />),
  );

  it("draws a different shape for each executor kind", () => {
    expect(new Set(shapes).size).toBe(3);
  });

  it.each(shapes)("hides the shape from assistive tech", (shape) => {
    expect(shape).toContain('aria-hidden="true"');
  });

  it("takes the caller's size", () => {
    expect(
      renderToStaticMarkup(<ExecutorMark className="h-9 w-9" kind="alpha" />),
    ).toContain("h-9 w-9");
  });
});

describe("HeaderTile", () => {
  it("shows an initial in black or white on a neutral fill", () => {
    const tile = html({ initial: "P", kind: "initial" });
    expect(tile).toContain(">P<");
    expect(tile).toContain("--shell-bubble-bg");
    expect(tile).toContain("--shell-text-primary");
    expect(tile).not.toContain("--status-");
  });

  it("draws a hairline round the tile", () => {
    expect(html({ initial: "P", kind: "initial" })).toContain(
      "border-[oklch(var(--shell-divider))]",
    );
  });

  it("shows the executor glyph on the same neutral tile", () => {
    const tile = html({ executor: "beta", kind: "executor" });
    expect(tile).toContain("<svg");
    expect(tile).toContain("--shell-bubble-bg");
    expect(tile).not.toContain("--status-");
  });
});

describe("HeaderTile with a protocol executor id", () => {
  it("draws the executor's own logo in place of the neutral shape", () => {
    const logo = html({
      executor: "alpha",
      executorId: EXECUTOR_IDS.claudeCode,
      kind: "executor",
    });
    const neutral = html({ executor: "alpha", kind: "executor" });
    expect(logo).toContain("<path");
    expect(logo).not.toBe(neutral);
    expect(logo).not.toContain("--status-");
  });

  it("falls back to a neutral terminal glyph for an id the shell does not know", () => {
    const unknown = html({
      executor: "alpha",
      executorId: "not-an-executor",
      kind: "executor",
    });
    expect(unknown).toContain("<svg");
    expect(unknown).toContain("aria-hidden");
  });
});

describe("MachineDot", () => {
  it("fills an online machine with the done status colour", () => {
    const dot = renderToStaticMarkup(<MachineDot online />);
    expect(dot).toContain("--status-done");
    expect(dot).toContain('aria-hidden="true"');
  });

  it("draws an offline machine as a hollow ring", () => {
    const dot = renderToStaticMarkup(<MachineDot online={false} />);
    expect(dot).toContain("border-[oklch(var(--status-ring))]");
    expect(dot).not.toContain("bg-[oklch(var(--status-done))]");
  });

  it("takes the caller's class", () => {
    expect(
      renderToStaticMarkup(<MachineDot className="mt-1.5" online />),
    ).toContain("mt-1.5");
  });
});

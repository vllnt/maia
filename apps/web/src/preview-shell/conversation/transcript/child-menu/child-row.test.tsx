import { EXECUTOR_IDS } from "@maiaos/protocol/executor";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { ChildSessionRef } from "../../..";

import { ChildRow } from "./child-row";

const PLAIN: ChildSessionRef = {
  executor: "alpha",
  id: "child-1",
  title: "Refactor the day view",
};
const LOGO: ChildSessionRef = {
  ...PLAIN,
  executorId: EXECUTOR_IDS.codex,
};

const html = (session: ChildSessionRef, running = false) =>
  renderToStaticMarkup(
    <ChildRow connector="start" running={running} session={session} />,
  );

describe("ChildRow executor icon", () => {
  it("draws the executor's own logo when the Session names a protocol executor", () => {
    const row = html(LOGO);
    expect(row).toContain("<path");
    expect(row).not.toBe(html(PLAIN));
  });

  it("hides the logo from assistive tech: the title names the Session", () => {
    const row = html(LOGO);
    expect(row).toContain('aria-hidden="true"');
    expect(row).toContain('aria-label="Open Session: Refactor the day view"');
  });

  it("keeps the neutral shape without an executor id", () => {
    expect(html(PLAIN)).toContain("lucide");
  });

  it("runs the ASCII spinner while the Session runs", () => {
    expect(html(LOGO, true)).toContain("ascii-run");
    expect(html(LOGO)).not.toContain("ascii-run");
  });
});

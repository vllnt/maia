import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { DetectedCli } from "../settings";
import { SectionView } from "../settings/sections";
import { SETTINGS_DATA } from "../testing/settings-access";

const ROWS: readonly DetectedCli[] = [
  {
    change: "install",
    executorId: "codex-cli",
    kind: "beta",
    name: "Codex CLI",
    readiness: "not-installed",
  },
  {
    change: "update",
    executorId: "claude-code",
    kind: "alpha",
    name: "Claude Code",
    readiness: "ready",
    version: "2.1.0",
  },
];

const htmlOf = (clis: readonly DetectedCli[]) =>
  renderToStaticMarkup(
    <SectionView
      data={{ ...SETTINGS_DATA, clis, connections: [] }}
      id="clis"
    />,
  );

const buttonsOf = (html: string) =>
  [...html.matchAll(/<button[^>]*>(Install|Update)<\/button>/gu)].map(
    ([, label]) => label,
  );

describe("a CLI row's install and update", () => {
  it("offers Install on a missing CLI and Update where the Node proposes a newer release", () => {
    expect(buttonsOf(htmlOf(ROWS))).toEqual(["Install", "Update"]);
  });

  it("offers nothing on a CLI that needs neither", () => {
    const settled = ROWS.map(({ change: _change, ...row }) => row);
    expect(buttonsOf(htmlOf(settled))).toEqual([]);
  });
});

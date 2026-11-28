import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Machine } from "../..";

import { MachineChip } from "./chip";

const STUDIO: Machine = {
  executors: [],
  id: "studio",
  load: 0.42,
  name: "studio-mac",
  online: true,
};
const LAB: Machine = { ...STUDIO, id: "lab", name: "lab-mini", online: false };

const html = (machine: Machine) =>
  renderToStaticMarkup(<MachineChip machine={machine} />);

describe("MachineChip", () => {
  it("names the machine and its state for assistive tech", () => {
    expect(html(STUDIO)).toContain(
      'aria-label="Runs on studio-mac, online. Machine menu"',
    );
    expect(html(LAB)).toContain(
      'aria-label="Runs on lab-mini, offline. Machine menu"',
    );
  });

  it("shows the name with a filled dot online and a ring offline", () => {
    expect(html(STUDIO)).toContain(">studio-mac<");
    expect(html(STUDIO)).toContain("--status-done");
    expect(html(LAB)).toContain("--status-ring");
  });

  it("opens a menu from the chip and keeps it closed until pressed", () => {
    const markup = html(STUDIO);
    expect(markup).toContain('aria-haspopup="menu"');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).not.toContain("Move to another machine");
  });
});

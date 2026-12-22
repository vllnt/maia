import { describe, expect, it } from "vitest";

import type { SectionCounts } from "../..";

import { linkView } from "./link-view";

const COUNTS: SectionCounts = {
  agents: 4,
  inbox: 3,
  routines: 1,
};

describe("linkView", () => {
  it("counts each screen's items with the noun of the screen", () => {
    expect(linkView("agents", COUNTS, "w1").summary).toBe("4 Agents");
    expect(linkView("routines", COUNTS, "w1").summary).toBe("1 Routine");
    expect(linkView("inbox", COUNTS, "w1").summary).toBe("3 items waiting");
    expect(linkView("goals", COUNTS, "w1").summary).toBeUndefined();
  });

  it("says when Agents or Routines were not counted, and keeps 0 for empty lists", () => {
    expect(linkView("agents", {}, "w1").summary).toBe(
      "Not counted on this page",
    );
    expect(linkView("routines", {}, "w1").summary).toBe(
      "Not counted on this page",
    );
    expect(linkView("agents", { agents: 0, routines: 0 }, "w1").summary).toBe(
      "0 Agents",
    );
    expect(linkView("routines", { agents: 0, routines: 0 }, "w1").summary).toBe(
      "0 Routines",
    );
  });

  it("says when the inbox is empty and when one item waits", () => {
    expect(linkView("inbox", { ...COUNTS, inbox: 0 }, "w1").summary).toBe(
      "Nothing waiting",
    );
    expect(linkView("inbox", { ...COUNTS, inbox: 1 }, "w1").summary).toBe(
      "1 item waiting",
    );
  });

  it("leads to the Workspace's own screen, which works today", () => {
    const agents = linkView("agents", COUNTS, "w1");
    expect(agents.href).toBe("/preview/w/w1/agents");
    expect(agents.action).toBe("Open Agents");
    expect(linkView("goals", COUNTS, "w1").href).toBe("/preview/w/w1/tasks");
    expect(linkView("inbox", COUNTS, "w1").href).toBe("/preview/w/w1/inbox");
    expect(linkView("routines", COUNTS, "w1").href).toBe(
      "/preview/w/w1/routines",
    );
  });

  it("explains every section in a sentence of its own", () => {
    const leads = (["agents", "goals", "inbox", "routines"] as const).map(
      (id) => linkView(id, COUNTS, "w1").lead,
    );
    expect(new Set(leads).size).toBe(4);
  });
});

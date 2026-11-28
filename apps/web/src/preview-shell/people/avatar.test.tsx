import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PrincipalAvatar } from "./avatar";
import type { Principal } from "./model";

const PERSON: Principal = {
  id: "person-noor",
  initials: "NH",
  kind: "person",
  name: "Noor Haddad",
  presence: "here",
};
const AGENT: Principal = {
  id: "agent-release",
  initials: "RM",
  kind: "agent",
  name: "Release manager",
  presence: "here",
};
const TEAM: Principal = {
  id: "team-mobile",
  initials: "MO",
  kind: "team",
  name: "Mobile",
  presence: "offline",
};

const html = (principal: Principal, size: "md" | "sm" | "stack") =>
  renderToStaticMarkup(<PrincipalAvatar principal={principal} size={size} />);

describe("PrincipalAvatar stack size", () => {
  it("is 20 px, between the small and the medium face", () => {
    expect(html(PERSON, "stack")).toContain("h-5 w-5");
    expect(html(PERSON, "md")).toContain("h-6 w-6");
    expect(html(PERSON, "sm")).toContain("h-[1.125rem]");
  });

  it("never shrinks in a flex row", () => {
    expect(html(PERSON, "stack")).toContain("shrink-0");
  });

  it("writes one letter, so the face beside it never covers part of a word", () => {
    expect(html(PERSON, "stack")).toContain(">N<");
    expect(html(PERSON, "stack")).not.toContain("NH");
    expect(html(TEAM, "stack")).toContain(">M<");
  });

  it("keeps the full initials at the other sizes", () => {
    expect(html(PERSON, "md")).toContain("NH");
    expect(html(PERSON, "sm")).toContain("NH");
  });

  it("marks an Agent with the square ◆ glyph alone, not its initial", () => {
    const agent = html(AGENT, "stack");
    expect(agent).toContain("◆");
    expect(agent).not.toContain(">R<");
    expect(agent).toContain("rounded-[var(--radius-control)]");
    expect(html(AGENT, "md")).toContain(">R<");
  });
});

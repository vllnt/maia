import { describe, expect, it } from "vitest";

import { choose, sessionCreateFieldsOf } from "../choice";
import type { PickerOffer } from "../offer";
import { NEW_CHOICE, OFFER, section } from "../testing/offers-fixture";

import { pickerSections } from "./sections";

describe("the tool set a new Session starts with", () => {
  const CODEX = "codex-cli";
  const vendorOffer: PickerOffer = {
    executors: [
      ...OFFER.executors,
      {
        efforts: [],
        glyph: "beta",
        id: CODEX,
        label: "Codex",
        models: [],
        permissions: ["default", "plan"],
      },
    ],
    mcpServers: ["echo", "docs"],
  };
  const sections = (choice: Parameters<typeof choose>[0]) =>
    pickerSections({ choice, options: vendorOffer, phase: "new" });
  const pick = (
    choice: Parameters<typeof choose>[0],
    kind: "mcp" | "tools",
    value: string,
  ) => choose(choice, vendorOffer, { kind, value });

  it("offers every tool group but core, and MCP servers for a vendor CLI alone", () => {
    const tools = sections(NEW_CHOICE).find(({ id }) => id === "tools");
    expect(tools?.items.map(({ value }) => value)).not.toContain("core");
    expect(tools?.items.map(({ value }) => value)).toContain("board");
    expect(sections(NEW_CHOICE).some(({ id }) => id === "mcp")).toBe(false);
    const vendor = { executor: CODEX };
    expect(
      sections(vendor)
        .find(({ id }) => id === "mcp")
        ?.items.map(({ value }) => value),
    ).toEqual(["echo", "docs"]);
    expect(
      pickerSections({
        choice: vendor,
        options: { executors: vendorOffer.executors },
        phase: "new",
      }).some(({ id }) => id === "mcp"),
    ).toBe(false);
  });

  it("shows neither set on a started Session", () => {
    expect(
      pickerSections({
        choice: { executor: CODEX },
        options: vendorOffer,
        phase: "started",
      }).filter(({ id }) => id === "mcp" || id === "tools"),
    ).toEqual([]);
  });

  it("offers an explicit reset when the started Session inherits its model and effort", () => {
    const started = pickerSections({
      changeable: { effort: true },
      choice: { executor: CODEX },
      options: vendorOffer,
      phase: "started",
    });
    expect(section(started, "effort")?.items).toContainEqual(
      expect.objectContaining({
        checked: true,
        label: "Use model default",
        value: "model-default",
      }),
    );
  });

  it("drops selected MCP servers on leaving the sandbox and disables their picks under host authority", () => {
    const host = choose(
      { executor: CODEX, mcpServers: ["echo"] },
      vendorOffer,
      { kind: "permission", value: "plan" },
    );
    expect(host).toEqual({ executor: CODEX, permission: "plan" });
    const mcp = sections(host).find(({ id }) => id === "mcp");
    expect(mcp?.note).toBe("MCP servers need the Maia sandbox");
    expect(mcp?.items.every(({ disabled }) => disabled)).toBe(true);
    expect(
      sessionCreateFieldsOf({ ...host, mcpServers: ["echo"] }, vendorOffer),
    ).toEqual({ executor: CODEX, hostAuthority: true, permission: "plan" });
    expect(
      sessionCreateFieldsOf(
        { ...host, checkout: "worktree", mcpServers: ["echo"] },
        vendorOffer,
      ).mcpServers,
    ).toEqual(["echo"]);
  });

  it("toggles each value, and an empty set leaves the choice", () => {
    const one = pick({ executor: CODEX }, "tools", "board");
    const two = pick(pick(one, "tools", "mailbox"), "mcp", "echo");
    expect(two).toEqual({
      executor: CODEX,
      mcpServers: ["echo"],
      tools: ["board", "mailbox"],
    });
    expect(
      sections(two)
        .find(({ id }) => id === "tools")
        ?.items.filter(({ checked }) => checked)
        .map(({ value }) => value),
    ).toEqual(["board", "mailbox"]);
    expect(pick(one, "tools", "board")).toEqual({ executor: CODEX });
  });

  it("sends the set to session.create, and MCP servers only to a vendor CLI the Node still lists them for", () => {
    expect(
      sessionCreateFieldsOf(
        { executor: CODEX, mcpServers: ["echo", "gone"], tools: ["board"] },
        vendorOffer,
      ),
    ).toEqual({ executor: CODEX, mcpServers: ["echo"], tools: ["board"] });
    expect(
      sessionCreateFieldsOf(
        { ...NEW_CHOICE, mcpServers: ["echo"], tools: ["board"] },
        vendorOffer,
      ),
    ).toEqual({
      ...sessionCreateFieldsOf(NEW_CHOICE, OFFER),
      tools: ["board"],
    });
  });
});

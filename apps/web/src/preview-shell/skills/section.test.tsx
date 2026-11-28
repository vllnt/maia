import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { type AgentEditor, blockedOf } from "./agent-editor";
import { ComposerSkills, opensSkills } from "./composer-strip";
import { MISSING } from "./gaps";
import {
  InstructionsSection,
  type InstructionsSectionProps,
} from "./instructions";
import type {
  Badge,
  FlowControls,
  FlowState,
  InstructionStack,
  PinView,
  SkillStatus,
} from "./model";
import { SkillsSection, type SkillsSectionProps } from "./section";

const controls = (state: FlowState): FlowControls => ({
  onAsk: vi.fn(),
  onCancel: vi.fn(),
  onConfirm: vi.fn(),
  state,
});

const BADGES: Readonly<Record<SkillStatus, Badge>> = {
  added: { text: "added here", tone: "needs-you" },
  current: { text: "current", tone: "done" },
  missing: { text: "missing", tone: "failed" },
  modified: { text: "modified", tone: "needs-you" },
  shadowed: { text: "shadowed", tone: "needs-you" },
};

const DIGEST = `sha256:${"a".repeat(64)}`;

const PIN: Extract<PinView, { readonly kind: "pinned" }> = {
  commit: "c".repeat(40),
  digest: DIGEST,
  kind: "pinned",
  previousDigest: `sha256:${"b".repeat(64)}`,
  rows: [
    {
      digest: DIGEST,
      level: "workspace",
      name: "deploy",
      shadows: [],
      status: "modified",
    },
    {
      level: "project",
      name: "review",
      shadows: ["workspace"],
      status: "shadowed",
    },
  ],
  state: "drift",
  tampered: false,
};

const skills = (extra: Partial<SkillsSectionProps> = {}) =>
  renderToStaticMarkup(
    <SkillsSection
      level="workspace"
      matrix={{
        columns: [{ id: "claude-code", label: "Claude Code" }],
        machine: "default",
        rows: [
          {
            cells: [{ kind: "unknown" }],
            name: "deploy",
            set: BADGES.modified,
          },
        ],
      }}
      onLevel={vi.fn()}
      onSetKey={vi.fn()}
      pin={{ pin: PIN, status: "ready" }}
      pinBadge={{ text: "drift", tone: "needs-you" }}
      rollback={controls({ step: "idle" })}
      setKey="team"
      setKeyValid
      statusBadge={BADGES}
      {...extra}
    />,
  );

describe("SkillsSection", () => {
  it("shows the pin, each Skill's state and the shadowed clash with the level it hides", () => {
    const markup = skills();
    expect(markup).toContain("drift");
    expect(markup).toContain("modified");
    expect(markup).toContain("shadowed");
    expect(markup).toContain("Project hides Workspace");
    expect(markup).toContain('value="team"');
  });

  it("puts this machine's CLIs in the matrix header and says their cells are not read yet, with no ask id", () => {
    const markup = skills();
    expect(markup).toContain("Sync on default");
    expect(markup).toContain("Claude Code");
    expect(markup).toContain("Not read yet");
    expect(markup).not.toMatch(/SK-\d/u);
  });

  it("offers rollback while an earlier pin exists, and keeps apply off saying why", () => {
    expect(skills()).not.toContain("There is no earlier pin");
    const { previousDigest: _previous, ...first } = PIN;
    const markup = skills({ pin: { pin: first, status: "ready" } });
    expect(markup).toContain(
      "There is no earlier pin under this key to restore.",
    );
    expect(skills()).toContain(MISSING.setApply.text);
  });

  it("says why a confirm is blocked instead of opening the dialog", () => {
    const markup = skills({
      rollback: controls({
        review: {
          blocked: "This Node has local edits.",
          confirm: "Roll back",
          description: "",
          title: "Roll back?",
        },
        step: "review",
      }),
    });
    expect(markup).toContain('role="alert"');
    expect(markup).toContain("This Node has local edits.");
  });

  it("says what the levels the Node cannot read yet would show, with no ask id or operation", () => {
    expect(skills({ level: "user" })).toContain(MISSING.userSkills.text);
    expect(skills({ level: "project" })).toContain(MISSING.projectSkills.text);
    expect(skills({ level: "agent" })).toContain(MISSING.agentSkills.text);
    const shown = (["user", "project", "agent"] as const).map((level) =>
      skills({ level }),
    );
    expect(shown.join("")).not.toMatch(/SK-\d|skills\.list/u);
  });
});

const STACK: InstructionStack = {
  capBytes: 32_768,
  layers: [
    {
      level: "user",
      state: { kind: "missing", missing: MISSING.userInstructions },
    },
    {
      level: "agent",
      state: {
        bytes: 5,
        digest: DIGEST,
        kind: "text",
        revision: "3",
        text: "Agent",
      },
    },
  ],
  over: false,
  totalBytes: 5,
};

const editor = (extra: Partial<AgentEditor> = {}): AgentEditor => ({
  agents: { status: "ready", value: [{ id: "agent_1", name: "Builder" }] },
  current: { bytes: 5, digest: DIGEST, revision: "3", text: "Agent" },
  draft: "Agent",
  draftBytes: 5,
  limitBytes: 16_384,
  onAgent: vi.fn(),
  onDraft: vi.fn(),
  onReset: vi.fn(),
  save: controls({ step: "idle" }),
  selected: "agent_1",
  ...extra,
});

const instructions = (extra: Partial<InstructionsSectionProps> = {}) =>
  renderToStaticMarkup(
    <InstructionsSection
      agent={editor()}
      level="project"
      onLevel={vi.fn()}
      onProject={vi.fn()}
      project={{
        change: { href: "/preview/w/w1/p/p1/s/new", onOpen: vi.fn() },
        overlay: { status: "ready" },
      }}
      projectId="p1"
      projects={[{ id: "p1", name: "Web" }]}
      stack={STACK}
      {...extra}
    />,
  );

describe("InstructionsSection", () => {
  it("shows the repository files without an editor and links to a New Session", () => {
    const markup = instructions();
    expect(markup).toContain("AGENTS.md · CLAUDE.md");
    expect(markup).toContain('href="/preview/w/w1/p/p1/s/new"');
    expect(markup).toContain("Change through a Session");
    expect(markup).not.toContain("<textarea");
  });

  it("shows the Node's note for the Project, when it has one, as text", () => {
    const markup = instructions({
      project: {
        overlay: {
          status: "ready",
          value: { bytes: 4, digest: DIGEST, revision: "2", text: "Note" },
        },
      },
    });
    expect(markup).toContain("Node note for this Project");
    expect(markup).toContain("Pick a Project first.");
  });

  it("edits an Agent's instruction through a preview", () => {
    const markup = instructions({ level: "agent" });
    expect(markup).toContain("<textarea");
    expect(markup).toContain("Preview change");
    expect(markup).toContain("Edit the text first.");
  });

  it("lists the levels in order with their state, and the CLI toggle off, with no ask id or operation", () => {
    const markup = instructions({ level: "user" });
    expect(markup).toContain(MISSING.userInstructions.text);
    expect(markup).toContain("rev 3");
    expect(markup).toContain("Keep my CLIs in sync");
    expect(markup).toMatch(/role="switch"[^>]*disabled=""/u);
    expect(markup).not.toMatch(/SK-\d|instructions\.show/u);
  });
});

describe("blockedOf", () => {
  it("lets a changed, non-empty text within the cap go to the Node", () => {
    expect(blockedOf(editor({ draft: "New", draftBytes: 3 }))).toBeUndefined();
    expect(blockedOf(editor({ draft: " ", draftBytes: 1 }))).toContain("empty");
    expect(blockedOf(editor({ draft: "x", draftBytes: 20_000 }))).toContain(
      "16.0 KiB",
    );
  });
});

describe("the composer's Skills section", () => {
  it("opens on a line that starts with $ or / and has no space yet", () => {
    expect(opensSkills("$")).toBe(true);
    expect(opensSkills("/de")).toBe(true);
    expect(opensSkills("$deploy now")).toBe(false);
    expect(opensSkills("ship $deploy")).toBe(false);
    expect(opensSkills("")).toBe(false);
  });

  it("says no Skills reach the Session instead of inventing a list", () => {
    expect(renderToStaticMarkup(<ComposerSkills draft="hello" />)).toBe("");
    const markup = renderToStaticMarkup(<ComposerSkills draft="$" />);
    expect(markup).toContain("No Skills reach this Session yet.");
    expect(markup).not.toMatch(/SK-\d|session\.skills/u);
  });
});

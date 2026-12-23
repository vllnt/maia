import {
  type AgentChange,
  type AgentRecord,
  type AgentsChangePreviewResult,
  EXECUTOR_IDS,
} from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import {
  agentId,
  makeAgent,
  PROJECT,
} from "../../../../testing/fixture-node.js";

import {
  changeRows,
  emptyPersona,
  type FieldErrors,
  HARNESSES,
  instructionBytes,
  MAX_INSTRUCTION_BYTES,
  type PersonaForm,
  personaOf,
  type PersonaTarget,
  validatePersona,
} from "./persona-draft.js";

const ACTOR = "actor_local_user";

const CREATE: PersonaTarget = { kind: "create", projectId: PROJECT };

const FORM: PersonaForm = {
  harness: EXECUTOR_IDS.codex,
  instruction: "Review pull requests.",
  name: "Reviewer",
};

/** An Agent that carries every spec field the form does not edit. */
const configured = (): AgentRecord => {
  const agent = makeAgent(1);
  return {
    ...agent,
    revision: "3",
    spec: {
      ...agent.spec,
      accountableActorId: "actor_someone_else",
      connectionId: "connection_01",
      effort: "high",
      homeSessionId: "session_home",
      managerAgentId: agentId(2),
      model: "model-a",
    },
  };
};

const draft = (
  form: PersonaForm,
  target: PersonaTarget = CREATE,
): AgentChange => {
  const result = validatePersona(form, { actorId: ACTOR, target });
  if (!result.ok) throw new Error("The form should validate.");
  return result.change;
};

const errorsOf = (
  form: PersonaForm,
  target: PersonaTarget = CREATE,
): FieldErrors => {
  const result = validatePersona(form, { actorId: ACTOR, target });
  if (result.ok) throw new Error("The form should not validate.");
  return result.errors;
};

describe("a form with nothing typed", () => {
  it("starts on the Claude Code harness with an empty name and instruction", () => {
    expect(emptyPersona()).toEqual({
      harness: EXECUTOR_IDS.claudeCode,
      instruction: "",
      name: "",
    });
  });

  it("names a field for each of the two the person must fill in", () => {
    expect(errorsOf(emptyPersona())).toEqual({
      instruction: "Enter an instruction.",
      name: "Enter a name.",
    });
  });

  it("offers the harnesses of the vendor CLIs and Maia's own runtimes", () => {
    expect(HARNESSES).toEqual(
      expect.arrayContaining([
        EXECUTOR_IDS.claudeCode,
        EXECUTOR_IDS.codex,
        EXECUTOR_IDS.maiaAgent,
        EXECUTOR_IDS.pi,
      ]),
    );
    expect(new Set(HARNESSES).size).toBe(HARNESSES.length);
  });
});

describe("a new Agent", () => {
  it("asks to create the Agent in the Project, local, accountable to the acting actor", () => {
    expect(draft(FORM)).toEqual({
      kind: "create",
      projectId: PROJECT,
      spec: {
        accountableActorId: ACTOR,
        harness: EXECUTOR_IDS.codex,
        instruction: "Review pull requests.",
        name: "Reviewer",
        placement: "local",
      },
    });
  });

  it("trims the name and keeps the instruction as typed", () => {
    const change = draft({
      ...FORM,
      instruction: "  Review pull requests.\n",
      name: "  Reviewer  ",
    });
    if (change.kind !== "create") throw new Error("Expected a creation.");
    expect(change.spec.name).toBe("Reviewer");
    expect(change.spec.instruction).toBe("  Review pull requests.\n");
  });
});

describe("the name", () => {
  it.each<[string, string, string]>([
    ["only spaces", "   ", "Enter a name."],
    ["over 128 characters", "n".repeat(129), "Use at most 128 characters."],
    [
      "a line break",
      "Re\nviewer",
      "Remove line breaks and control characters.",
    ],
    [
      "a control character",
      "Re\u0007viewer",
      "Remove line breaks and control characters.",
    ],
  ])("refuses a name of %s", (_what, name, words) => {
    expect(errorsOf({ ...FORM, name })).toEqual({ name: words });
  });

  it("accepts a name of exactly 128 characters", () => {
    expect(
      validatePersona(
        { ...FORM, name: "n".repeat(128) },
        {
          actorId: ACTOR,
          target: CREATE,
        },
      ).ok,
    ).toBe(true);
  });
});

describe("the instruction", () => {
  it("counts UTF-8 bytes, which exceed the characters of a multibyte text", () => {
    expect(instructionBytes("abc")).toBe(3);
    expect(instructionBytes("é")).toBe(2);
    expect(instructionBytes("\u{1F600}")).toBe(4);
  });

  it.each<[string, string, string]>([
    ["only blanks", " \n\t ", "Enter an instruction."],
    ["a NUL character", "Review\0pull requests.", "Remove NUL characters."],
    [
      "one byte over the limit",
      "a".repeat(MAX_INSTRUCTION_BYTES + 1),
      `Use at most ${String(MAX_INSTRUCTION_BYTES)} bytes. This one is ${String(MAX_INSTRUCTION_BYTES + 1)}.`,
    ],
    [
      "fewer characters than the limit but more bytes",
      "é".repeat(MAX_INSTRUCTION_BYTES / 2 + 1),
      `Use at most ${String(MAX_INSTRUCTION_BYTES)} bytes. This one is ${String(MAX_INSTRUCTION_BYTES + 2)}.`,
    ],
  ])("refuses an instruction of %s", (_what, instruction, words) => {
    expect(errorsOf({ ...FORM, instruction })).toEqual({ instruction: words });
  });

  it.each<[string, string]>([
    ["exactly the limit in ASCII", "a".repeat(MAX_INSTRUCTION_BYTES)],
    ["exactly the limit in two-byte characters", "é".repeat(8192)],
  ])("accepts an instruction of %s", (_what, instruction) => {
    expect(
      validatePersona(
        { ...FORM, instruction },
        {
          actorId: ACTOR,
          target: CREATE,
        },
      ).ok,
    ).toBe(true);
  });

  it("reports every failed field at once", () => {
    expect(errorsOf({ ...FORM, instruction: "", name: "" })).toEqual({
      instruction: "Enter an instruction.",
      name: "Enter a name.",
    });
  });
});

describe("the persona of an existing Agent", () => {
  it("fills the form with the name, harness and instruction of its spec", () => {
    expect(personaOf(makeAgent(1).spec)).toEqual({
      harness: EXECUTOR_IDS.claudeCode,
      instruction: "Review pull requests.",
      name: "Reviewer 1",
    });
  });

  it("asks to revise that Agent at the revision the list showed", () => {
    const agent = configured();
    const change = draft(
      { ...personaOf(agent.spec), name: "Senior reviewer" },
      { agent, kind: "revise" },
    );
    expect(change).toMatchObject({
      agentId: agent.id,
      expectedRevision: "3",
      kind: "revise",
    });
  });

  it("keeps the Connection, model, effort, home Session and manager that the form does not edit", () => {
    const agent = configured();
    const change = draft(personaOf(agent.spec), { agent, kind: "revise" });
    if (change.kind !== "revise") throw new Error("Expected a revision.");
    expect(change.spec).toEqual({
      ...agent.spec,
      accountableActorId: ACTOR,
    });
  });

  it("names the acting actor as accountable, not the one who made the Agent", () => {
    const agent = configured();
    const change = draft(personaOf(agent.spec), { agent, kind: "revise" });
    if (change.kind !== "revise") throw new Error("Expected a revision.");
    expect(agent.spec.accountableActorId).not.toBe(ACTOR);
    expect(change.spec.accountableActorId).toBe(ACTOR);
  });

  it("refuses a harness that does not document the effort the Agent keeps", () => {
    const base = configured();
    const agent: AgentRecord = {
      ...base,
      spec: { ...base.spec, effort: "ultra", harness: EXECUTOR_IDS.codex },
    };
    const form = { ...personaOf(agent.spec), harness: EXECUTOR_IDS.claudeCode };
    expect(errorsOf(form, { agent, kind: "revise" })).toEqual({
      harness:
        "This Agent's ultra effort does not fit claude-code. Choose a harness that supports it.",
    });
    expect(
      validatePersona(personaOf(agent.spec), {
        actorId: ACTOR,
        target: { agent, kind: "revise" },
      }).ok,
    ).toBe(true);
  });

  it("lets a new Agent pick any harness, as it keeps no effort", () => {
    HARNESSES.forEach((harness) => {
      expect(
        validatePersona(
          { ...FORM, harness },
          {
            actorId: ACTOR,
            target: CREATE,
          },
        ).ok,
      ).toBe(true);
    });
  });
});

const previewOf = (
  change: AgentChange,
  current?: AgentRecord,
): AgentsChangePreviewResult => ({
  actorId: ACTOR,
  agentId: current?.id ?? agentId(9),
  change,
  commandId: "command_01",
  ...(current === undefined ? {} : { current }),
  expiresAt: "2026-10-02T12:00:30.000Z",
  inputDigest: `sha256:${"c".repeat(64)}`,
  issuedAt: "2026-10-02T12:00:00.000Z",
  method: "agents.change.preview",
  proof: "q".repeat(43),
});

describe("the rows of a preview", () => {
  it("shows each field of a new Agent as new, with no current value", () => {
    const rows = changeRows(previewOf(draft(FORM)));
    expect(rows).toEqual([
      { changed: true, label: "Name", next: "Reviewer" },
      { changed: true, label: "Harness", next: EXECUTOR_IDS.codex },
      { changed: true, label: "Instruction", next: "Review pull requests." },
      { changed: true, label: "Accountable", next: ACTOR },
    ]);
  });

  it("shows the current and the new value of a revision, and marks only what changed", () => {
    const agent = makeAgent(1);
    const change = draft(
      {
        ...personaOf(agent.spec),
        harness: EXECUTOR_IDS.codex,
        name: "Senior reviewer",
      },
      { agent, kind: "revise" },
    );
    expect(changeRows(previewOf(change, agent))).toEqual([
      {
        changed: true,
        current: "Reviewer 1",
        label: "Name",
        next: "Senior reviewer",
      },
      {
        changed: true,
        current: EXECUTOR_IDS.claudeCode,
        label: "Harness",
        next: EXECUTOR_IDS.codex,
      },
      {
        changed: false,
        current: "Review pull requests.",
        label: "Instruction",
        next: "Review pull requests.",
      },
      { changed: false, current: ACTOR, label: "Accountable", next: ACTOR },
    ]);
  });
});

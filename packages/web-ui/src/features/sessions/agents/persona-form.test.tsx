import {
  type AgentChange,
  type AgentRecord,
  type AgentsChangeConfirmResult,
  type AgentsChangePreviewResult,
  type AgentSpec,
  EXECUTOR_IDS,
} from "@maiaos/sdk";
import { Effect } from "effect";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { CommandCall } from "../../../command/index.js";
import type { Fault } from "../../../host/index.js";
import { HostProvider } from "../../../host/index.js";
import { agentId, makeAgent, PROJECT } from "../../../testing/fixture-node.js";
import { scriptedReads } from "../../../testing/scripted-reads.js";
import { answerWith } from "../../../testing/scripted-transport.js";

import {
  type FieldErrors,
  HARNESSES,
  type PersonaForm,
  personaOf,
  type PersonaTarget,
  validatePersona,
} from "./persona-draft.js";
import {
  ActorFault,
  actorRead,
  PersonaEditor,
  PersonaView,
  type PersonaViewProps,
} from "./persona-form.js";
import { focusOnMount, personaChangeRun } from "./persona-status.js";

const ACTOR = "actor_local_user";
const AT = "2026-10-02T12:00:00.000Z";
const LATER = "2026-10-02T12:05:00.000Z";
const DIGEST = `sha256:${"c".repeat(64)}`;
const PROOF = "q".repeat(43);

const CREATE: PersonaTarget = { kind: "create", projectId: PROJECT };
const AGENT = makeAgent(1);
const REVISE: PersonaTarget = { agent: AGENT, kind: "revise" };

const FORM: PersonaForm = {
  harness: EXECUTOR_IDS.codex,
  instruction: "Review pull requests.",
  name: "Reviewer",
};

const CALL: CommandCall = {
  commandId: "command_test",
  options: { messageId: "panel_test", signal: new AbortController().signal },
};

const noop = (): void => undefined;

/** The `null` React hands a ref callback on unmount, which the lint forbids as a literal. */
const nil: null = JSON.parse("null");

const changeOf = (form: PersonaForm, target: PersonaTarget): AgentChange => {
  const result = validatePersona(form, { actorId: ACTOR, target });
  if (!result.ok) throw new Error("The form should validate.");
  return result.change;
};

/** The Node verifies that a confirmed Agent carries the spec of the change. */
const specOf = (change: AgentChange): AgentSpec => {
  if (change.kind === "disable") throw new Error("Expected a spec.");
  return change.spec;
};

const previewOf = (
  change: AgentChange,
  current?: AgentRecord,
): AgentsChangePreviewResult => ({
  actorId: ACTOR,
  agentId: current?.id ?? agentId(9),
  change,
  commandId: CALL.commandId,
  ...(current === undefined ? {} : { current }),
  expiresAt: "2026-10-02T12:00:30.000Z",
  inputDigest: DIGEST,
  issuedAt: AT,
  method: "agents.change.preview",
  proof: PROOF,
});

/** What the Node answers a confirmation with: the Agent as saved and the receipt that binds it. */
const confirmedOf = (
  agent: AgentRecord,
  kind: "create" | "revise",
): AgentsChangeConfirmResult => ({
  actorId: ACTOR,
  agent,
  commandId: CALL.commandId,
  delivery: "new",
  inputDigest: DIGEST,
  kind,
  method: "agents.change.confirm",
  receipt: {
    actorId: ACTOR,
    aggregateRevision: agent.revision,
    commandId: CALL.commandId,
    createdAt: agent.updatedAt,
    eventCursor: "3",
    method: "agents.change.confirm",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: agent.id, type: "agent" },
    updatedAt: agent.updatedAt,
  },
});

const CREATE_CHANGE = changeOf(FORM, CREATE);
const CREATE_PREVIEW = previewOf(CREATE_CHANGE);
const CREATED = confirmedOf(
  { ...makeAgent(9), spec: specOf(CREATE_CHANGE) },
  "create",
);

const REVISE_CHANGE = changeOf(
  { ...personaOf(AGENT.spec), harness: EXECUTOR_IDS.codex, name: "Senior" },
  REVISE,
);
const REVISE_PREVIEW = previewOf(REVISE_CHANGE, AGENT);
const REVISED = confirmedOf(
  { ...AGENT, revision: "2", spec: specOf(REVISE_CHANGE), updatedAt: LATER },
  "revise",
);

const view = (overrides: Partial<PersonaViewProps> = {}): string =>
  renderToStaticMarkup(
    <PersonaView
      errors={{}}
      form={FORM}
      mode="create"
      onBack={noop}
      onChange={noop}
      onClose={noop}
      onConfirm={noop}
      onPreview={noop}
      onRetry={noop}
      state={{ status: "idle" }}
      {...overrides}
    />,
  );

/** The attributes of the button with this name, or undefined when there is none. */
const buttonOf = (html: string, name: string): string | undefined =>
  new RegExp(`<button([^>]*)>${name}</button>`, "u").exec(html)?.[1];

const status = (html: string): string =>
  (/<p aria-live="polite"[^>]*>([^<]*)<\/p>/u.exec(html)?.[1] ?? "").replaceAll(
    "&#x27;",
    "'",
  );

describe("the form", () => {
  it("labels every field and ties each label to its control", () => {
    const html = view();
    expect(html).toContain('<label for="persona-name">Name</label>');
    expect(html).toContain(
      '<label for="persona-instruction">Instruction</label>',
    );
    expect(html).toContain('<label for="persona-harness">Harness</label>');
    expect(html).toMatch(/<input[^>]*id="persona-name"[^>]*value="Reviewer"/u);
    expect(html).toMatch(/<textarea[^>]*id="persona-instruction"/u);
    expect(html).toMatch(/<select[^>]*id="persona-harness"/u);
    expect(html).toContain("Review pull requests.</textarea>");
  });

  it("offers every harness and selects the one in the form", () => {
    const html = view();
    HARNESSES.forEach((harness) => {
      expect(html).toContain(`<option value="${harness}"`);
    });
    expect(html).toMatch(/<option value="codex-cli" selected="">/u);
    expect(html.match(/selected=""/gu)).toHaveLength(1);
  });

  it("counts the bytes of the instruction against the limit", () => {
    expect(view()).toContain(
      '<p class="persona-hint" id="persona-instruction-hint">21 of 16384 bytes.</p>',
    );
    expect(view({ form: { ...FORM, instruction: "éé" } })).toContain(
      "4 of 16384 bytes.",
    );
  });

  it("offers Preview and Cancel, and says nothing until something happens", () => {
    const html = view();
    expect(buttonOf(html, "Preview")).not.toContain("disabled");
    expect(buttonOf(html, "Cancel")).not.toContain("disabled");
    expect(status(html)).toBe("");
  });

  it("marks each field that failed and ties its words to it", () => {
    const errors: FieldErrors = {
      instruction: "Enter an instruction.",
      name: "Enter a name.",
    };
    const html = view({ errors });
    expect(html).toContain(
      '<p class="persona-error" id="persona-name-error">Enter a name.</p>',
    );
    expect(html).toMatch(
      /<input[^>]*aria-describedby="persona-name-error"[^>]*aria-invalid="true"/u,
    );
    expect(html).toMatch(
      /<textarea[^>]*aria-describedby="persona-instruction-hint persona-instruction-error"[^>]*aria-invalid="true"/u,
    );
    expect(html).toMatch(/<select[^>]*aria-invalid="false"/u);
    expect(status(html)).toBe("Fix the marked fields, then preview again.");
  });

  it("disables the fields and the buttons while the Node makes the preview", () => {
    const html = view({ state: { status: "previewing" } });
    expect(html).toMatch(/<fieldset[^>]*disabled=""/u);
    expect(buttonOf(html, "Preview")).toContain("disabled");
    expect(buttonOf(html, "Cancel")).toContain("disabled");
    expect(status(html)).toBe("Asking the Node for a preview…");
  });
});

describe("the focus after the form and its preview swap", () => {
  it("moves to the element it is given as it mounts, and ignores an unmount", () => {
    const focused: string[] = [];
    focusOnMount({
      focus: () => {
        focused.push("heading");
      },
    });
    focusOnMount(nil);
    expect(focused).toEqual(["heading"]);
  });
});

describe("the preview of a new Agent", () => {
  const html = view({
    state: { preview: CREATE_PREVIEW, status: "previewed" },
  });

  it("shows what the Node returned for each field, all new, and the Agent it will create", () => {
    expect(html).toContain(
      '<h3 id="persona-preview-title" tabindex="-1">Preview</h3>',
    );
    expect(html).toContain(agentId(9));
    expect(html).toContain('aria-label="Changes"');
    ["Name", "Harness", "Instruction", "Accountable"].forEach((label) => {
      expect(html).toContain(`<p class="persona-field-name">${label}</p>`);
    });
    expect(html).toContain('<pre class="persona-text">Reviewer</pre>');
    expect(html).toContain(`<pre class="persona-text">${ACTOR}</pre>`);
    expect(html.match(/data-changed="true"/gu)).toHaveLength(4);
    expect(html).not.toContain("Current");
    expect(html).not.toContain("Unchanged");
    expect(html).toContain(
      '<time dateTime="2026-10-02T12:00:30.000Z">2026-10-02 12:00 UTC</time>',
    );
  });

  it("asks to create it, can go back to the form, and has no form fields", () => {
    expect(buttonOf(html, "Create Agent")).not.toContain("disabled");
    expect(buttonOf(html, "Back to edit")).not.toContain("disabled");
    expect(html).not.toContain("<label");
    expect(status(html)).toBe(
      "Preview ready. Review it, then create the Agent.",
    );
  });

  it("disables both buttons while the confirmation is in flight", () => {
    const confirming = view({
      state: { preview: CREATE_PREVIEW, status: "confirming" },
    });
    expect(buttonOf(confirming, "Create Agent")).toContain("disabled");
    expect(buttonOf(confirming, "Back to edit")).toContain("disabled");
    expect(status(confirming)).toBe("Creating the Agent…");
  });
});

describe("the preview of a revision", () => {
  const html = view({
    mode: "revise",
    state: { preview: REVISE_PREVIEW, status: "previewed" },
  });

  it("shows the current and the new value of what changed, and only the value of what did not", () => {
    expect(html.match(/data-changed="true"/gu)).toHaveLength(2);
    expect(html.match(/data-changed="false"/gu)).toHaveLength(2);
    expect(html.match(/>Current</gu)).toHaveLength(2);
    expect(html.match(/>New</gu)).toHaveLength(2);
    expect(html.match(/>Unchanged</gu)).toHaveLength(2);
    expect(html).toContain('<pre class="persona-text">Reviewer 1</pre>');
    expect(html).toContain('<pre class="persona-text">Senior</pre>');
  });

  it("names the Agent and the revision the change starts from", () => {
    expect(html).toContain(`<dt>Agent ID</dt><dd>${AGENT.id}</dd>`);
    expect(html).toContain("<dt>Revision</dt><dd>1</dd>");
  });

  it("asks to save the changes", () => {
    expect(buttonOf(html, "Save changes")).not.toContain("disabled");
    expect(buttonOf(html, "Create Agent")).toBeUndefined();
    expect(status(html)).toBe(
      "Preview ready. Review it, then save the changes.",
    );
    const saving = view({
      mode: "revise",
      state: { preview: REVISE_PREVIEW, status: "confirming" },
    });
    expect(buttonOf(saving, "Save changes")).toContain("disabled");
    expect(status(saving)).toBe("Saving the changes…");
  });
});

describe("a saved Agent", () => {
  it("says what the Node created and offers the way back to the Agents", () => {
    const html = view({ state: { receipt: CREATED, status: "done" } });
    expect(status(html)).toBe("Created Reviewer.");
    expect(buttonOf(html, "Back to Agents")).toBeDefined();
    expect(html).not.toContain("<label");
    expect(html).not.toContain("Preview");
  });

  it("says which revision a change was saved as", () => {
    const html = view({
      mode: "revise",
      state: { receipt: REVISED, status: "done" },
    });
    expect(status(html)).toBe("Saved Senior as revision 2.");
  });
});

type State = PersonaViewProps["state"];

type Failed = Extract<State, { readonly status: "failed" }>;

const failure = (
  stage: "confirm" | "preview",
  reason: "conflict" | "denied" | "offline" | "unavailable",
): Failed => ({ reason, stage, status: "failed" });

/** A refusal the Node gave with its own code, as the command classes it. */
const refusal = (reason: "invalid" | "unknown", code: string): Failed => ({
  code,
  reason,
  stage: "preview",
  status: "failed",
});

const UNANSWERED_CONFIRM = failure("confirm", "offline");

describe("the words of a failed preview", () => {
  it.each<["create" | "revise", State, string]>([
    [
      "create",
      failure("preview", "denied"),
      "This session may not create Agents.",
    ],
    [
      "revise",
      failure("preview", "denied"),
      "This session may not change Agents.",
    ],
    [
      "create",
      failure("preview", "unavailable"),
      "This Node does not offer Agent changes yet.",
    ],
    [
      "create",
      failure("preview", "offline"),
      "The Node did not answer. Try again.",
    ],
    [
      "create",
      failure("preview", "conflict"),
      "The Project is gone. Go back to Agents and pick it again.",
    ],
    [
      "revise",
      failure("preview", "conflict"),
      "The Agent changed or is disabled. Go back to Agents and open it again.",
    ],
    [
      "create",
      refusal("invalid", "path_invalid"),
      "The Node refused this Agent. Check its fields.",
    ],
    [
      "create",
      refusal("unknown", "configuration_invalid"),
      "The Node refused these settings. Check that the harness is set up on this Node, then preview again.",
    ],
    [
      "create",
      refusal("unknown", "storage_failed"),
      "The Node could not save the Agent.",
    ],
    [
      "revise",
      { reason: "unknown", stage: "preview", status: "failed" },
      "The Node could not save the Agent.",
    ],
  ])("words the %s failure", (mode, state, words) => {
    expect(status(view({ mode, state }))).toBe(words);
  });
});

describe("the words of a failed confirmation", () => {
  it.each<["create" | "revise", State, string]>([
    [
      "create",
      { preview: CREATE_PREVIEW, ...UNANSWERED_CONFIRM },
      "The Node did not answer, so the Agent may already exist. Try again to find out.",
    ],
    [
      "revise",
      { preview: REVISE_PREVIEW, ...UNANSWERED_CONFIRM },
      "The Node did not answer, so the change may already be saved. Try again to find out.",
    ],
    [
      "create",
      failure("confirm", "conflict"),
      "The preview expired or the Agent changed. Preview again.",
    ],
  ])("words the %s failure", (mode, state, words) => {
    expect(status(view({ mode, state }))).toBe(words);
  });
});

describe("the screen after a failure", () => {
  it("keeps the form open to edit after a failed preview", () => {
    const html = view({ state: failure("preview", "denied") });
    expect(html).toContain('<label for="persona-name">Name</label>');
    expect(buttonOf(html, "Preview")).not.toContain("disabled");
  });

  it("keeps the preview after an unanswered confirmation and offers the same confirmation again", () => {
    const html = view({
      state: { preview: CREATE_PREVIEW, ...UNANSWERED_CONFIRM },
    });
    expect(buttonOf(html, "Try again")).not.toContain("disabled");
    expect(buttonOf(html, "Back to edit")).toBeDefined();
    expect(buttonOf(html, "Create Agent")).toBeUndefined();
    expect(html).toContain("Preview</h3>");
  });

  it("drops the preview of a refused confirmation and asks for a new one on the form", () => {
    const html = view({ state: failure("confirm", "conflict") });
    expect(html).toContain('<label for="persona-name">Name</label>');
    expect(html).not.toContain("Preview</h3>");
  });

  it("shows the fields that need a fix before an old failure", () => {
    const html = view({
      errors: { name: "Enter a name." },
      state: failure("preview", "offline"),
    });
    expect(status(html)).toBe("Fix the marked fields, then preview again.");
  });
});

describe("an editor that does not know who the session acts as", () => {
  it.each<[Fault, string]>([
    [
      "denied",
      "This session may not read who it acts as, so it cannot change Agents.",
    ],
    [
      "not_found",
      "The Node holds no record of who this session acts as, so Agents cannot be changed here.",
    ],
    [
      "offline",
      "The Node did not say who this session acts as. Agents can be changed when it answers.",
    ],
    [
      "unavailable",
      "This Node does not say who a session acts as (context.show), so Agents cannot be changed here yet.",
    ],
  ])("says why a %s read offers no form", (fault, words) => {
    const html = renderToStaticMarkup(
      <ActorFault fault={fault} onClose={noop} />,
    );
    expect(html).toContain(`data-state="${fault}"`);
    expect(html).toContain(words);
    expect(buttonOf(html, "Back to Agents")).toBeDefined();
    expect(html).not.toContain("<form");
  });

  it("waits for the Node's answer before it shows a form", () => {
    const { host } = scriptedReads(answerWith({}));
    const html = renderToStaticMarkup(
      <HostProvider value={host}>
        <PersonaEditor onClose={noop} target={CREATE} />
      </HostProvider>,
    );
    expect(html).toContain("Loading your identity…");
    expect(html).not.toContain("<form");
  });
});

describe("the requests of a new Agent", () => {
  it("previews a new Agent, then confirms with the digest and proof the preview returned, under one command ID", async () => {
    const { client, requests } = scriptedReads(
      answerWith({
        "agents.change.confirm": { result: CREATED },
        "agents.change.preview": { result: CREATE_PREVIEW },
      }),
    );
    const run = personaChangeRun(client);
    const preview = await run.preview(CREATE_CHANGE, CALL);
    expect(preview).toEqual(CREATE_PREVIEW);
    await expect(run.confirm(CREATE_CHANGE, preview, CALL)).resolves.toEqual(
      CREATED,
    );
    expect(
      requests.map(({ method, parameters }) => ({ method, parameters })),
    ).toEqual([
      {
        method: "agents.change.preview",
        parameters: { change: CREATE_CHANGE, commandId: "command_test" },
      },
      {
        method: "agents.change.confirm",
        parameters: {
          change: CREATE_CHANGE,
          commandId: "command_test",
          inputDigest: DIGEST,
          proof: PROOF,
        },
      },
    ]);
  });
});

describe("the requests of a revision", () => {
  it("names the Agent and the revision a revision starts from, and reads back the Agent as it stands", async () => {
    const { client, requests } = scriptedReads(
      answerWith({
        "agents.change.confirm": { result: REVISED },
        "agents.change.preview": { result: REVISE_PREVIEW },
      }),
    );
    const run = personaChangeRun(client);
    const preview = await run.preview(REVISE_CHANGE, CALL);
    expect(preview.current).toEqual(AGENT);
    const saved = await run.confirm(REVISE_CHANGE, preview, CALL);
    expect(saved.agent.revision).toBe("2");
    expect(requests[0]?.parameters).toMatchObject({
      change: {
        agentId: AGENT.id,
        expectedRevision: "1",
        kind: "revise",
        spec: { name: "Senior" },
      },
    });
    expect(requests[1]?.parameters).toMatchObject({
      inputDigest: DIGEST,
      proof: PROOF,
    });
  });
});

describe("a refused request", () => {
  it.each([
    [
      "preview",
      { "agents.change.preview": { refusal: "authorization_failed" } },
    ],
    [
      "confirmation",
      {
        "agents.change.confirm": { refusal: "revision_conflict" },
        "agents.change.preview": { result: REVISE_PREVIEW },
      },
    ],
  ])("rejects when the Node refuses the %s", async (_step, replies) => {
    const { client } = scriptedReads(answerWith(replies));
    const run = personaChangeRun(client);
    const attempt = async () =>
      run.confirm(REVISE_CHANGE, await run.preview(REVISE_CHANGE, CALL), CALL);
    await expect(attempt()).rejects.toThrow();
  });
});

const CONTEXT = {
  actorId: ACTOR,
  allowedActions: [],
  attachmentUsed: false,
  contextRevision: "1",
  method: "context.show",
  principal: { id: "client_local", kind: "client" },
  schemaVersion: "maia.invocation-context/v1",
} as const;

describe("the actor of a change", () => {
  it("is the one the Node says this session acts as", async () => {
    const { client, requests } = scriptedReads(
      answerWith({ "context.show": { result: CONTEXT } }),
    );
    await expect(Effect.runPromise(actorRead(client))).resolves.toBe(ACTOR);
    expect(requests.map(({ method }) => method)).toEqual(["context.show"]);
  });

  it.each<[Fault, { readonly refusal: string } | { readonly silence: true }]>([
    ["unavailable", { refusal: "unsupported_method" }],
    ["denied", { refusal: "authorization_failed" }],
    ["offline", { silence: true }],
  ])("is a %s fault when the Node does not say", async (fault, reply) => {
    const { client } = scriptedReads(answerWith({ "context.show": reply }));
    await expect(
      Effect.runPromise(Effect.flip(actorRead(client))),
    ).resolves.toBe(fault);
  });
});

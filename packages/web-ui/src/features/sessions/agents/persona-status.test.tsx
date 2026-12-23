import { describe, expect, it } from "vitest";

import { scriptedReads } from "../../../testing/scripted-reads.js";
import { answerWith } from "../../../testing/scripted-transport.js";

import { type FieldErrors, HARNESSES } from "./persona-draft/index.js";
import { focusOnMount, personaChangeRun } from "./persona-status.js";
import {
  AGENT,
  buttonOf,
  CALL,
  CREATE_CHANGE,
  CREATE_PREVIEW,
  CREATED,
  DIGEST,
  failure,
  FORM,
  PROOF,
  refusal,
  REVISE_CHANGE,
  REVISE_PREVIEW,
  REVISED,
  type State,
  status,
  UNANSWERED_CONFIRM,
  view,
} from "./testing/persona-fixture.js";

/** The `null` React hands a ref callback on unmount, which the lint forbids as a literal. */
const nil: null = JSON.parse("null");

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

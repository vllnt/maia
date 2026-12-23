import { Effect } from "effect";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Fault } from "../../../host/index.js";
import { HostProvider } from "../../../host/index.js";
import { agentId } from "../../../testing/fixture-node.js";
import { scriptedReads } from "../../../testing/scripted-reads.js";
import { answerWith } from "../../../testing/scripted-transport.js";

import { ActorFault, actorRead, PersonaEditor } from "./persona-form.js";
import {
  ACTOR,
  AGENT,
  buttonOf,
  CONTEXT,
  CREATE,
  CREATE_PREVIEW,
  CREATED,
  failure,
  noop,
  REVISE_PREVIEW,
  REVISED,
  status,
  UNANSWERED_CONFIRM,
  view,
} from "./testing/persona-fixture.js";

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

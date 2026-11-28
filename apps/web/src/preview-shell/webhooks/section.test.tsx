import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { ChangeFlow } from "../node-flow";
import type { FlowState } from "../skills";

import {
  cliLineOf,
  draftProblemOf,
  EMPTY_DRAFT,
  toggledEvent,
  type WebhookAsk,
} from "./model";
import { WebhooksSection } from "./section";

const ROWS = [
  {
    events: ["session.idle"],
    id: "hook_one",
    revision: "4",
    url: "https://a.example/in",
  },
] as const;

const NOTHING = () => {
  // The render test presses nothing.
};

const flowAt = (state: FlowState): ChangeFlow<WebhookAsk> => ({
  ask: NOTHING,
  onAsk: NOTHING,
  onCancel: NOTHING,
  onConfirm: NOTHING,
  state,
});

const DRAFT = {
  allowPrivate: true,
  events: ["session.idle", "node.started"],
  secretEnv: "MAIA_WEBHOOK_SECRET_HOOK",
  url: "https://a.example/in",
} as const;

describe("a new webhook's draft", () => {
  it("says what the Node would refuse before it asks", () => {
    expect(draftProblemOf(EMPTY_DRAFT)).toContain("http or https address");
    expect(
      draftProblemOf({ ...DRAFT, url: "https://me:pw@a.example/in" }),
    ).toContain("without a user name");
    expect(
      draftProblemOf({ ...DRAFT, secretEnv: "maia_webhook_secret_hook" }),
    ).toContain("in capitals");
    expect(draftProblemOf({ ...DRAFT, events: [] })).toBe(
      "Pick at least one event to post.",
    );
    expect(draftProblemOf(DRAFT)).toBeUndefined();
  });

  it("keeps the events in the Node's order", () => {
    expect(
      toggledEvent(toggledEvent(EMPTY_DRAFT, "session.idle"), "node.started")
        .events,
    ).toEqual(["node.started", "session.idle"]);
    expect(toggledEvent(DRAFT, "session.idle").events).toEqual([
      "node.started",
    ]);
  });

  it("names the CLI line of the exact change", () => {
    expect(cliLineOf({ draft: DRAFT, kind: "add" })).toBe(
      "maia webhooks add --url https://a.example/in --secret-env MAIA_WEBHOOK_SECRET_HOOK --event session.idle --event node.started --allow-private",
    );
    expect(
      cliLineOf({ kind: "remove", revision: "4", webhookId: "hook_one" }),
    ).toBe("maia webhooks remove hook_one --expected-revision 4");
  });
});

describe("Settings › Webhooks", () => {
  it("offers Remove on each webhook and the add form, which waits for a full draft", () => {
    const markup = renderToStaticMarkup(
      <WebhooksSection
        change={flowAt({ step: "idle" })}
        read={{ rows: ROWS, status: "ready" }}
      />,
    );
    expect(markup).toContain(
      'aria-label="Remove the webhook to https://a.example/in"',
    );
    expect(markup).toMatch(/<button[^>]*disabled[^>]*>Add webhook/u);
    expect(markup).toContain("session.turn.completed");
  });

  it("shows the Node's refusal with the CLI line that makes the change", () => {
    const markup = renderToStaticMarkup(
      <WebhooksSection
        change={flowAt({
          step: "failed",
          text: "This confirmation needs a trusted client.",
        })}
        read={{ rows: ROWS, status: "ready" }}
      />,
    );
    expect(markup).toContain("This confirmation needs a trusted client.");
    expect(markup).toContain("The browser could not make this change.");
    expect(markup).toContain("maia webhooks remove");
  });

  it("shows the Node's receipt once it confirmed", () => {
    expect(
      renderToStaticMarkup(
        <WebhooksSection
          change={flowAt({
            step: "done",
            text: "Webhook removed at revision 5. Receipt receipt_01.",
          })}
          read={{ rows: [], status: "ready" }}
        />,
      ),
    ).toContain("Webhook removed at revision 5. Receipt receipt_01.");
  });

  it("before the page connects, lists the webhooks with the CLI line and no control", () => {
    const markup = renderToStaticMarkup(
      <WebhooksSection read={{ rows: ROWS, status: "ready" }} />,
    );
    expect(markup).toContain("https://a.example/in");
    expect(markup).toContain("maia webhooks add");
    expect(markup).not.toContain("Add webhook");
    expect(markup).not.toContain(">Remove<");
  });

  it("names the CLI line when the Node refused the list", () => {
    expect(
      renderToStaticMarkup(
        <WebhooksSection
          read={{ status: "failed", text: "The Node refused." }}
        />,
      ),
    ).toContain("maia webhooks list");
  });
});

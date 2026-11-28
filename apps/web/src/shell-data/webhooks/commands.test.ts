import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import {
  failedWith,
  fakePage,
  type Sent,
  succeeded,
} from "../../testing/fake-page";
import {
  confirmedOf,
  DIGEST,
  HOOK_ID,
  hookOf,
  previewOf,
  PROOF,
  SPEC,
} from "../../testing/webhook-fixtures";

import {
  confirmWebhookChange,
  previewWebhookChange,
  readWebhookRows,
} from "./commands";
import { webhookReceipt, webhookReview } from "./reviews";

type Body = {
  readonly method: string;
  readonly parameters: Record<string, unknown> & {
    readonly change?: object;
    readonly commandId?: string;
  };
};

const bodyOf = ({ body }: Sent): Body => {
  const parsed: unknown = JSON.parse(body);
  const { payload } = parsed as { readonly payload: Body };
  return payload;
};

const run = <TValue, TError>(
  answer: (sent: Sent) => Response,
  program: Effect.Effect<TValue, TError, Connection>,
) => {
  const page = fakePage(answer);
  const layer = Layer.succeed(Connection, makeConnection(page.platform));
  return Effect.runPromise(
    Effect.result(program).pipe(Effect.provide(layer)),
  ).then((result) => ({ page, result }));
};

/** A Node that previews and confirms any change it gets, as `kind`. */
const nodeFor =
  (kind: "add" | "remove", extra: object = {}) =>
  (sent: Sent) => {
    const { method, parameters } = bodyOf(sent);
    return method === "webhooks.change.preview"
      ? succeeded(
          sent,
          previewOf(parameters.change ?? {}, parameters.commandId ?? "", extra),
        )
      : succeeded(sent, confirmedOf(kind, parameters.commandId ?? "", "1"));
  };

const ADD = {
  draft: {
    allowPrivate: false,
    events: ["session.idle"],
    secretEnv: SPEC.secretEnv,
    url: SPEC.url,
  },
  kind: "add",
} as const;

describe("Settings › Webhooks over the Node", () => {
  it("lists the webhooks that still post, each with the revision a removal names", async () => {
    const { result } = await run(
      (sent) =>
        succeeded(sent, {
          items: [
            hookOf({ revision: "4" }),
            hookOf({ id: `hook_${"b".repeat(32)}`, state: "removed" }),
          ],
          method: "webhooks.list",
        }),
      readWebhookRows,
    );
    expect(result._tag === "Success" && result.success).toEqual([
      { events: ["session.idle"], id: HOOK_ID, revision: "4", url: SPEC.url },
    ]);
  });

  it("adds a webhook: the preview, then the confirmation that repeats its command ID, digest and proof", async () => {
    const { page, result } = await run(
      nodeFor("add"),
      previewWebhookChange(ADD).pipe(Effect.flatMap(confirmWebhookChange)),
    );
    const [preview, confirm] = page.sent.map(bodyOf);
    expect(preview).toMatchObject({
      method: "webhooks.change.preview",
      parameters: { change: { kind: "add", spec: SPEC } },
    });
    expect(confirm).toEqual({
      method: "webhooks.change.confirm",
      parameters: {
        change: { kind: "add", spec: SPEC },
        commandId: preview?.parameters.commandId,
        inputDigest: DIGEST,
        proof: PROOF,
      },
    });
    expect(result._tag === "Success" && webhookReceipt(result.success)).toBe(
      "Webhook added at revision 1. Receipt receipt_01.",
    );
  });

  it("removes a webhook at the revision the page read, and the review counts the deliveries it deletes", async () => {
    const current = hookOf({ revision: "4" });
    const { page, result } = await run(
      nodeFor("remove", { current, deletesDeliveries: 3 }),
      previewWebhookChange({
        kind: "remove",
        revision: "4",
        webhookId: HOOK_ID,
      }),
    );
    expect(page.sent.map(bodyOf)[0]?.parameters.change).toEqual({
      expectedRevision: "4",
      kind: "remove",
      webhookId: HOOK_ID,
    });
    expect(result._tag === "Success" && webhookReview(result.success)).toEqual({
      confirm: "Remove webhook",
      description: `The Node stops posting to ${SPEC.url} and deletes its 3 deliveries. Nothing changes until you confirm.`,
      title: `Remove the webhook to ${SPEC.url}?`,
    });
  });

  it("fails with the Node's words when it refuses the browser's confirmation", async () => {
    const { result } = await run(
      (sent) =>
        bodyOf(sent).method === "webhooks.change.preview"
          ? nodeFor("add")(sent)
          : failedWith(
              sent,
              {
                code: "authorization_denied",
                message: "This confirmation needs a trusted client.",
              },
              403,
            ),
      previewWebhookChange(ADD).pipe(Effect.flatMap(confirmWebhookChange)),
    );
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { text: expect.stringContaining("trusted client") },
    });
  });
});

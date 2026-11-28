import { HOOK_EVENT_KINDS, type WebhookSpec } from "@maiaos/protocol";

import type { WebhookEntry } from "../settings";

/** An event a webhook can post, as the Node names it. */
export type HookKind = WebhookSpec["events"][number];

/** The protocol's list names every event a webhook spec takes. */
const isHookKind = (kind: string): kind is HookKind =>
  HOOK_EVENT_KINDS.includes(kind);

/** Every event a webhook can post, in the Node's order. */
export const HOOK_KINDS: readonly HookKind[] =
  HOOK_EVENT_KINDS.filter(isHookKind);

/** One webhook as the section lists it, with the revision a removal names once the page read the Node itself. */
export type WebhookRow = WebhookEntry & { readonly revision?: string };

/** What the person typed for a new webhook. */
export type WebhookDraft = {
  readonly allowPrivate: boolean;
  readonly events: readonly HookKind[];
  readonly secretEnv: string;
  readonly url: string;
};

/** A change the section asks the Node for: add one webhook, or remove one at the revision the page read. */
export type WebhookAsk =
  | {
      readonly draft: WebhookDraft;
      readonly kind: "add";
      readonly onDone?: () => void;
    }
  | {
      readonly kind: "remove";
      readonly revision: string;
      readonly webhookId: string;
    };

/** The section's read of the Node's webhooks. */
export type WebhooksRead =
  | { readonly rows: readonly WebhookRow[]; readonly status: "ready" }
  | { readonly status: "failed"; readonly text: string }
  | { readonly status: "loading" };

export const EMPTY_DRAFT: WebhookDraft = {
  allowPrivate: false,
  events: [],
  secretEnv: "",
  url: "",
};

const SECRET_ENV = /^[A-Z][A-Z0-9_]{0,63}$/u;

const isWebAddress = (text: string) => {
  if (text.length < 8 || text.length > 2048 || !URL.canParse(text))
    return false;
  const { password, protocol, username } = new URL(text);
  return (
    (protocol === "http:" || protocol === "https:") &&
    username === "" &&
    password === ""
  );
};

/** Why the Node would refuse the draft, in words, or nothing when it may ask. */
export const draftProblemOf = (draft: WebhookDraft): string | undefined => {
  if (!isWebAddress(draft.url))
    return "Type the http or https address the Node posts to, without a user name or password.";
  if (!SECRET_ENV.test(draft.secretEnv))
    return "Name the environment variable on the Node that holds the signing secret, in capitals, such as WEBHOOK_SECRET.";
  if (draft.events.length === 0) return "Pick at least one event to post.";
  return undefined;
};

/** The draft with one event in or out. */
export const toggledEvent = (
  draft: WebhookDraft,
  kind: HookKind,
): WebhookDraft => ({
  ...draft,
  events: draft.events.includes(kind)
    ? draft.events.filter((event) => event !== kind)
    : HOOK_KINDS.filter(
        (event) => event === kind || draft.events.includes(event),
      ),
});

const ADD_LINE =
  "maia webhooks add --url <http-url> --secret-env <VARIABLE> --event <kind>...";

/** The CLI line that makes the same change, for a change the browser could not make. */
export const cliLineOf = (ask?: WebhookAsk): string => {
  if (ask === undefined)
    return `${ADD_LINE}  ·  maia webhooks remove <webhook-id> --expected-revision <revision>`;
  if (ask.kind === "remove")
    return `maia webhooks remove ${ask.webhookId} --expected-revision ${ask.revision}`;
  const { allowPrivate, events, secretEnv, url } = ask.draft;
  return [
    `maia webhooks add --url ${url} --secret-env ${secretEnv}`,
    ...events.map((event) => `--event ${event}`),
    ...(allowPrivate ? ["--allow-private"] : []),
  ].join(" ");
};

import {
  HOOK_SCHEMA_VERSION,
  type HookBody,
  hookBodySchema,
  type WebhookSpec,
} from "@maiaos/protocol";

import type { HookDraft } from "./project.js";

/** What the Node resolves about the hook's Session when it delivers: IDs and user labels. */
export type HookContext = {
  readonly labels?: Readonly<Record<string, string>>;
  readonly projectId?: string;
};

/** The control characters and lone surrogates a label may not carry. */
const clean = (value: string): string =>
  value.replaceAll(/[\p{Cc}\p{Cs}]/gu, "");

const cleanLabels = (labels: HookContext["labels"]) =>
  Object.fromEntries(
    Object.entries(labels ?? {})
      .map(([key, value]) => [clean(key), clean(value)] as const)
      .filter(([key, value]) => key !== "" && value !== "")
      .slice(0, 8),
  );

/**
 * The kinds whose body carries no label (D-376): a goal-drift hook is IDs and
 * kinds alone, and a label is text a person set. The protocol refuses a label
 * on them, so a kind missing here fails to build instead of leaking one.
 */
const LABEL_FREE_KINDS: ReadonlySet<HookDraft["kind"]> = new Set([
  "drift.raised",
  "drift.settled",
]);

/** Builds the strict `maia.hook.v1` body; a draft or context that does not fit throws. */
export const buildHookBody = (input: {
  readonly context: HookContext;
  readonly deliveryId: string;
  readonly draft: HookDraft;
}): HookBody => {
  const { context, deliveryId, draft } = input;
  const labels = LABEL_FREE_KINDS.has(draft.kind)
    ? {}
    : cleanLabels(context.labels);
  return hookBodySchema.parse({
    context: {
      node: draft.node,
      ...(Object.keys(labels).length === 0 ? {} : { labels }),
      ...(context.projectId === undefined
        ? {}
        : { projectId: context.projectId }),
      ...(draft.sessionId === undefined ? {} : { sessionId: draft.sessionId }),
    },
    deliveryId,
    event: {
      data: draft.data,
      id: draft.eventId,
      kind: draft.kind,
      ts: draft.ts,
    },
    sample: draft.kind === "webhook.test",
    schemaVersion: HOOK_SCHEMA_VERSION,
  });
};

/**
 * A filter on a field the event does not carry never matches. A label filter
 * reads the Session's labels from `context` when the body carries none, so a
 * hook still selects a goal drift by a label the body never sends.
 */
export const matchesSpec = (
  spec: Pick<WebhookSpec, "events" | "filters">,
  body: HookBody,
  context: HookContext = {},
): boolean => {
  if (!spec.events.includes(body.event.kind)) return false;
  const { node, projectId } = body.context;
  const labels = body.context.labels ?? cleanLabels(context.labels);
  return spec.filters.every(({ key, value }) => {
    if (key === "node") return node === value;
    if (key === "project") return projectId === value;
    return labels[key.slice("label.".length)] === value;
  });
};

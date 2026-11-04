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

/** Builds the strict `maia.hook.v1` body; a draft or context that does not fit throws. */
export const buildHookBody = (input: {
  readonly context: HookContext;
  readonly deliveryId: string;
  readonly draft: HookDraft;
}): HookBody => {
  const { context, deliveryId, draft } = input;
  const labels = cleanLabels(context.labels);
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

/** A filter on a field the event does not carry never matches. */
export const matchesSpec = (
  spec: Pick<WebhookSpec, "events" | "filters">,
  body: HookBody,
): boolean => {
  if (!spec.events.includes(body.event.kind)) return false;
  const { labels, node, projectId } = body.context;
  return spec.filters.every(({ key, value }) => {
    if (key === "node") return node === value;
    if (key === "project") return projectId === value;
    return labels?.[key.slice("label.".length)] === value;
  });
};

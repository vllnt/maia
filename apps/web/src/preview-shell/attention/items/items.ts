import { FAILED_VERB } from "../../../words";
import type { AttentionItem, NodeInboxEntry } from "../..";
import {
  type HealthTransition,
  healthTransitionId,
  healthTransitionTitle,
  MACHINES_HREF,
  pressureResources,
} from "../../settings/machines";

const SESSION_NOTICE = new Map<NodeInboxEntry["kind"], string>([
  ["approval", "Asks for your approval"],
  ["failed_turn", FAILED_VERB],
  ["finished_session", "Finished"],
  ["must_read", "Asks you to read something"],
  ["question", "Asked you a question"],
  ["secret_request", "Asks for a secret"],
]);

export const sessionAttentionOf = (
  entry: NodeInboxEntry,
  place: { readonly href: string; readonly title: string },
): AttentionItem | undefined => {
  const body = SESSION_NOTICE.get(entry.kind);
  if (body === undefined) return;
  return {
    ...place,
    at: Date.parse(entry.at),
    body,
    id: `inbox:${entry.id}:${entry.revision}`,
    ...(entry.sessionId === undefined ? {} : { sessionId: entry.sessionId }),
    tag: `maia-inbox-${entry.id}`,
  };
};

export const hostAttentionOf = (incident: HealthTransition): AttentionItem => ({
  at: incident.at,
  body:
    incident.pressure === undefined ? "" : pressureResources(incident.pressure),
  href: MACHINES_HREF,
  id: healthTransitionId(incident),
  tag: `maia-host-${incident.id}`,
  title: healthTransitionTitle(incident),
});

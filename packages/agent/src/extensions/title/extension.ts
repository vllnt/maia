// Provenance: the unnamed-session fallback of an earlier private harness configuration
// extensions/pi-session-title/lifecycle.ts at commit
// b90808fbd2e51301ab8351367c69c5166c44ead7 (D-069). The source asked paid
// models for titles; Maia names a session from its first request without a
// model call and never renames one that has a name.
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";

import { heuristicTitle } from "./title.js";

const MAXIMUM_REQUESTS = 8;

const messageText = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part: unknown) => {
      if (typeof part !== "object" || part === null) return [];
      const text: unknown = Reflect.get(part, "text");
      return Reflect.get(part, "type") === "text" && typeof text === "string"
        ? [text]
        : [];
    })
    .join("\n");
};

const userRequests = (context: ExtensionContext): readonly string[] =>
  context.sessionManager
    .getBranch()
    .flatMap((entry) =>
      entry.type === "message" && entry.message.role === "user"
        ? [messageText(entry.message.content)]
        : [],
    )
    .slice(0, MAXIMUM_REQUESTS);

/** Names an unnamed session after a run settles, from its first request. */
export const titleExtension = (pi: ExtensionAPI): void => {
  pi.on("agent_settled", (_event, context) => {
    if (pi.getSessionName() !== undefined) return;
    const title = userRequests(context)
      .map((request) => heuristicTitle(request))
      .find((candidate) => candidate.length > 0);
    if (title !== undefined) pi.setSessionName(title);
  });
};

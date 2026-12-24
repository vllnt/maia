import type { ConversationRef } from "../../lookup";

export const SYNC: ConversationRef = {
  kind: "session",
  sessionId: "pantry-sync",
};

export const IGNORE = () => {
  // The render test sends nothing.
};

import { allEvents, expect, read, sessions, verify } from "../verify.mjs";

/**
 * Run against the Node that restored a snapshot, once its agent is
 * approved there: every Session it holds kept a finished turn, its events
 * read back, and its transcript reads back with the agent's answer, as
 * the backup and restore page promises.
 */
verify(import.meta.url, () => {
  const restored = sessions();
  expect(restored.length > 0, "no session survived the restore");
  restored.forEach((session) => {
    expect(
      allEvents(session).some(
        ({ eventType }) => eventType === "turn.completed",
      ),
      `${session.id} lost its turn.completed event`,
    );
    const { messages } = read("session", "history", "read", session.id);
    expect(
      messages.some(({ role, text }) => role === "assistant" && text !== ""),
      `${session.id} has no answer in its transcript`,
    );
  });
});

import { allEvents, expect, read, sessions, verify } from "../verify.mjs";

/**
 * Run against the Node that restored a snapshot: every Session it
 * holds kept its finished turn, its events read back, and its transcript
 * reads back with the agent's answer, as the backup and restore page
 * promises.
 */
verify(import.meta.url, () => {
  const restored = sessions().filter(
    ({ latestTurnState }) => latestTurnState === "completed",
  );
  expect(restored.length > 0, "no session kept a finished turn");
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

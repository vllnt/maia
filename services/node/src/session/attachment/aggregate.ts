/**
 * A Session's claim on its native session journals on its own history, apart
 * from the Session's revision: `session.attached` and `session.detached`
 * (D-426). The Session writes the first when it adopts and the claim's store
 * writes the rest, so that history has one home neither of them owns. Events
 * already journaled carry this name; renaming it would cut them off.
 */
export const sessionAttachmentAggregate = (sessionId: string) => ({
  aggregateId: sessionId,
  aggregateType: "session-attachment",
});

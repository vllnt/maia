import { doneSessions, expect, sessions, verify } from "../verify.mjs";

verify(import.meta.url, () => {
  expect(
    sessions().some(({ parentSessionId }) => parentSessionId !== undefined),
    "no helper session was spawned",
  );
  doneSessions(2);
});

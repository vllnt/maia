import { doneSessions, expect, receipts, verify } from "../verify.mjs";

verify(import.meta.url, () => {
  expect(receipts("session.spawn") > 0, "no helper session was spawned");
  doneSessions(2);
});

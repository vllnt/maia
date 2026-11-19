import { doneSessions, expect, fixture, receipts, verify } from "../verify.mjs";

verify(import.meta.url, () => {
  fixture();
  doneSessions(1);
  expect(
    receipts("approval.respond") > 0,
    "no permission request was answered",
  );
});

import { accounts, doneSessions, expect, verify } from "../verify.mjs";

verify(import.meta.url, () => {
  const ids = accounts();
  expect(ids.length > 0, "no enabled agent account");
  expect(
    doneSessions(1).some((s) => ids.includes(s.executor?.connectionId ?? "")),
    "no finished turn ran on an existing account",
  );
});

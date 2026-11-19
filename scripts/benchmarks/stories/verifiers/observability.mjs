import { doneSessions, eventCount, expect, read, verify } from "../verify.mjs";

verify(import.meta.url, () => {
  doneSessions(1).forEach((s) => {
    expect(eventCount(s, "turn.completed") > 0, `${s.id} has no recorded turn`);
  });
  expect(
    read("receipt", "list", "--limit", "1").items.length === 1,
    "no receipt",
  );
});

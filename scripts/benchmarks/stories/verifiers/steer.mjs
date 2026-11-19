import {
  doneSessions,
  eventCount,
  expect,
  fixture,
  verify,
} from "../verify.mjs";

verify(import.meta.url, () => {
  fixture();
  const steered = doneSessions(1).some((s) => eventCount(s, "turn.queued") > 1);
  expect(steered, "no session took a second message");
});

import {
  doneSessions,
  eventCount,
  expect,
  latestTurn,
  verify,
} from "../verify.mjs";

verify(import.meta.url, () => {
  const answered = doneSessions(1).some(
    (s) =>
      latestTurn(s, true).responseText?.toLowerCase().includes("kumquat") &&
      eventCount(s, "turn.completed") > 1,
  );
  expect(answered, "no session answered kumquat to a second message");
});

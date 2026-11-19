import {
  eventCount,
  expect,
  receipts,
  sessions,
  settledNode,
  verify,
} from "../verify.mjs";

verify(import.meta.url, () => {
  settledNode();
  expect(receipts("turn.cancel") > 0, "no queued turn was cancelled");
  const skipped = sessions().some(
    (s) => eventCount(s, "turn.queued") > eventCount(s, "turn.started"),
  );
  expect(skipped, "every queued turn ran");
});

import { expect, fires, verify } from "../verify.mjs";

verify(import.meta.url, () => {
  const finished = fires().some(
    (f) =>
      f.triggerKind === "cron" &&
      f.outcome === "started" &&
      f.turnState === "completed",
  );
  expect(finished, "no scheduled run finished its turn");
});

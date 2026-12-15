import { expect, ready, sessions, verify } from "../verify.mjs";

verify(import.meta.url, () => {
  ready();
  const idle = sessions().filter((s) => s.activity === "idle");
  expect(idle.length >= 8, `${String(idle.length)} of 8 sessions idle`);
});

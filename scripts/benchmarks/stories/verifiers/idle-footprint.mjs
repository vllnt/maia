import { expect, ready, sessions, verify } from "../verify.mjs";

verify(import.meta.url, () => {
  ready();
  const idle = sessions().filter((s) => s.activity === "idle");
  expect(idle.length >= 16, `${String(idle.length)} of 16 sessions idle`);
});

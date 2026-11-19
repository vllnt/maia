import { doneSessions, fixture, verify } from "../verify.mjs";

verify(import.meta.url, () => {
  fixture();
  doneSessions(3);
});

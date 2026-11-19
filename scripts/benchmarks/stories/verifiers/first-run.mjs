import { doneSessions, ready, verify } from "../verify.mjs";

verify(import.meta.url, () => {
  ready();
  doneSessions(1);
});

import { restarted, settledNode, verify } from "../verify.mjs";

verify(import.meta.url, () => {
  settledNode();
  restarted();
});

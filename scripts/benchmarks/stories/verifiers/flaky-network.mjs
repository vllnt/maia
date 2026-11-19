import { settledNode, verify } from "../verify.mjs";

verify(import.meta.url, () => {
  settledNode();
});

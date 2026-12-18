import { checkSecrets } from "../secret-checks.mjs";
import { verify } from "../verify.mjs";

/**
 * Run against the Node of the secrets story: the refusals every default
 * Node gives, and no value anywhere (`checkSecrets`). The use itself is
 * the secrets-echo story's.
 */
verify(import.meta.url, () => {
  checkSecrets(false);
});

import { checkSecrets } from "../secret-checks.mjs";
import { verify } from "../verify.mjs";

/**
 * Run against the Node of the secrets-echo story: the secrets story's
 * checks, and the uses at the echo origin, each masked, with the redirect
 * refused (`checkSecrets`).
 */
verify(import.meta.url, () => {
  checkSecrets(true);
});

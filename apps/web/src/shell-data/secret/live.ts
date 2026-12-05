import { useCommand } from "../../host";
import type { SecretEntry, SecretSet } from "../../preview-shell/secrets";

import { setSecret } from "./commands";

/** Sets a secret through the page's Node; the view gets the state, never a request of its own. */
export const useLiveSecretEntry = (): SecretEntry => {
  const { reset, run, state } = useCommand<SecretSet>();
  return {
    reset,
    set: (ask, value) => {
      run(setSecret(ask, value));
    },
    state,
  };
};

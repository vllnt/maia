import { useState } from "react";

import { useCommand } from "../../host";
import type { SecretEntry, SecretSet } from "../../preview-shell/secrets";

import { setSecret } from "./commands";

/** Sets a secret through the page's Node; the view gets the state, never a request of its own. */
export const useLiveSecretEntry = (): SecretEntry => {
  const { reset, run, state } = useCommand<SecretSet>();
  const [name, setName] = useState<string>();
  return {
    ...(name === undefined ? {} : { name }),
    reset,
    set: (ask, value) => {
      setName(ask.name);
      run(setSecret(ask, value));
    },
    state,
  };
};

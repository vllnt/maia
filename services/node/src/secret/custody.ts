import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type { SecretStoreService } from "../secret-store/index.js";

const noNamedCustody = () =>
  makeNodeRuntimeError(
    "configuration_invalid",
    'This Node\'s secret store cannot hold a secret set by name: the owner-only files hold Connection keys alone. Nothing was posted or stored. Set node.secret_store = "managed" in config.toml on a profile with no Connection to use the macOS Keychain or Linux systemd-creds.',
  );

/**
 * Fails closed unless the Node's store can hold a secret set by name, so a
 * Session never posts a card no person could answer and a person never types
 * a value the store would refuse. A Node with no store refuses the same way.
 */
export const requireNamedCustody = (
  store: SecretStoreService | undefined,
): Effect.Effect<void, NodeRuntimeError> =>
  store?.holdsNamedSecrets === true
    ? Effect.void
    : Effect.fail(noNamedCustody());

import { Effect } from "effect";

import { makeMemorySecretStore } from "./memory-secret-store.js";
import { describeSecretStoreContract } from "./secret-store-contract.js";

describeSecretStoreContract("memory", Effect.sync(makeMemorySecretStore));

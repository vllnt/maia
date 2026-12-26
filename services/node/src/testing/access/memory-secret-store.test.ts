import { Effect } from "effect";

import { describeSecretStoreContract } from "../secret-store-contract.js";

import { makeMemorySecretStore } from "./memory-secret-store.js";

describeSecretStoreContract("memory", Effect.sync(makeMemorySecretStore));

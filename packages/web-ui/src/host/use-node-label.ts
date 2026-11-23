import { useEffect, useState } from "react";

import type { LocalNodeClient } from "@maiaos/sdk";
import { Effect } from "effect";

import { nodeNameOf } from "./client.js";
import { launchEffect } from "./runtime.js";

/** The name one client's Node gave. */
type Named = { readonly client: LocalNodeClient; readonly name: string };

/**
 * The label of the Node a client reaches: the name the Node gives itself, read
 * once per client. `fallback` stands until the Node answers and whenever it
 * does not. A Node's name is a protocol identifier and holds no space, so a
 * `fallback` with a space, such as `This Node`, equals no name: a screen that
 * compares a name with the label, as the Routines import does with a file's
 * `host`, refuses while the label is the fallback.
 */
export const useNodeLabel = (
  client: LocalNodeClient,
  fallback: string,
): string => {
  const [named, setNamed] = useState<Named | undefined>();
  useEffect(
    () =>
      launchEffect(
        nodeNameOf(client).pipe(
          Effect.flatMap((name) =>
            Effect.sync(() => {
              setNamed({ client, name });
            }),
          ),
          Effect.ignore,
        ),
      ),
    [client],
  );
  return named?.client === client ? named.name : fallback;
};

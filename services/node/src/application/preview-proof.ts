import { randomBytes } from "node:crypto";

import { Effect } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors.js";

// Node issues the opaque proof; clients can return it but cannot declare a
// confirmation verified. Storage binds its digest to actor, intent and expiry.
export const issuePreviewProof = Effect.try({
  catch: () =>
    makeNodeRuntimeError(
      "storage_failed",
      "The preview proof could not be generated.",
    ),
  try: () => randomBytes(32).toString("base64url"),
});

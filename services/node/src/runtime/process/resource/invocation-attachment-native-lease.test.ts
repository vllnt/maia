import { readSync } from "node:fs";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  INVOCATION_ATTACHMENT_CREDENTIAL_BYTES,
  openInvocationAttachmentNativeLease,
} from "./invocation-attachment-native-lease.js";

describe("native IC1 attachment lease", () => {
  it("creates an anonymous exact-byte descriptor and closes it with scope", async () => {
    const credential = Buffer.alloc(
      INVOCATION_ATTACHMENT_CREDENTIAL_BYTES,
      165,
    );
    let descriptor = -1;
    const observed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const lease = yield* openInvocationAttachmentNativeLease(credential);
          descriptor = lease.descriptor;
          const bytes = Buffer.alloc(INVOCATION_ATTACHMENT_CREDENTIAL_BYTES);
          expect(readSync(descriptor, bytes, 0, bytes.byteLength, 0)).toBe(
            bytes.byteLength,
          );
          return bytes;
        }),
      ),
    );
    expect(observed).toEqual(credential);
    expect(() => readSync(descriptor, Buffer.alloc(1), 0, 1, 0)).toThrow();
  });

  it("rejects every non-32-byte credential before opening a descriptor", async () => {
    const results = await Promise.all(
      [0, 31, 33, 4096].map((length) =>
        Effect.runPromise(
          Effect.scoped(
            Effect.result(
              openInvocationAttachmentNativeLease(Buffer.alloc(length)),
            ),
          ),
        ),
      ),
    );
    expect(
      results.every(
        (result) =>
          result._tag === "Failure" &&
          result.failure.code === "transport_failed",
      ),
    ).toBe(true);
  });
});

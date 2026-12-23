import {
  type BigIntStats,
  close as closeFileDescriptor,
  fstat as inspectFileDescriptor,
  read as readFileDescriptor,
  type Stats,
} from "node:fs";
import { dirname } from "node:path";

import {
  LOCAL_NODE_TOKEN_LENGTH,
  localNodeTokenSchema,
} from "@maiaos/protocol";
import { INVOCATION_ATTACHMENT_CREDENTIAL_BYTES } from "@maiaos/protocol/invocation-context-candidate";
import * as Effect from "effect/Effect";

import {
  failTransport,
  type LocalNodeTransportError,
  makeTransportError,
} from "./failure.js";
import {
  hasPrivateMode,
  type NoFollowReadStep,
  ownedByCurrentUser,
  readFileNoFollow,
  utf8Decoder,
  validatePrivateDirectory,
} from "./private-files.js";

const INVOCATION_ATTACHMENT_DESCRIPTOR = 3;

const INVOCATION_ATTACHMENT_READ_DEADLINE = "1 second";

const MAX_CREDENTIAL_FILE_BYTES = LOCAL_NODE_TOKEN_LENGTH + 1;

const NEWLINE_BYTE = 10;

const validateCredentialMetadata = Effect.fn(
  "LocalNodeTransport.validateCredentialMetadata",
)(function* (
  metadata: BigIntStats,
): Effect.fn.Return<void, LocalNodeTransportError> {
  if (
    !metadata.isFile() ||
    metadata.isSymbolicLink() ||
    metadata.nlink !== 1n ||
    metadata.size > BigInt(MAX_CREDENTIAL_FILE_BYTES)
  ) {
    return yield* failTransport(
      "credential_invalid",
      "The Maia local credential is unsafe.",
    );
  }
  if (!ownedByCurrentUser(metadata)) {
    return yield* failTransport(
      "credential_invalid",
      "The Maia local credential has an invalid owner.",
    );
  }
  if (!hasPrivateMode(metadata)) {
    return yield* failTransport(
      "credential_invalid",
      "The Maia local credential is not private.",
    );
  }
});

const decodeCredential = Effect.fn("LocalNodeTransport.decodeCredential")(
  function* (bytes: Buffer): Effect.fn.Return<string, LocalNodeTransportError> {
    return yield* Effect.try({
      catch: () =>
        makeTransportError(
          "credential_invalid",
          "The Maia local credential is invalid.",
        ),
      try: () => {
        if (
          bytes.byteLength !== MAX_CREDENTIAL_FILE_BYTES ||
          bytes[MAX_CREDENTIAL_FILE_BYTES - 1] !== NEWLINE_BYTE
        ) {
          throw new Error("Invalid local credential framing.");
        }
        const token = utf8Decoder.decode(
          bytes.subarray(0, LOCAL_NODE_TOKEN_LENGTH),
        );
        return localNodeTokenSchema.parse(token);
      },
    });
  },
);

/** What the local credential read reports for each step of its no-follow read. */
const CREDENTIAL_READ_FAILURES = {
  changed: "The Maia local credential changed while being read.",
  close: "The Maia local credential could not be closed.",
  open: "The Maia local credential is unavailable.",
  read: "The Maia local credential could not be read.",
  stat: "The Maia local credential metadata is unavailable.",
  unsafe: "The Maia local credential is unsafe.",
} as const satisfies Record<NoFollowReadStep, string>;

export const readCredential = Effect.fn("LocalNodeTransport.readCredential")(
  function* (
    credentialPath: string,
  ): Effect.fn.Return<string, LocalNodeTransportError> {
    yield* validatePrivateDirectory(dirname(credentialPath)).pipe(
      Effect.mapError(() =>
        makeTransportError(
          "credential_invalid",
          "The Maia local credential directory is unsafe.",
        ),
      ),
    );
    return yield* readFileNoFollow({
      check: validateCredentialMetadata,
      decode: decodeCredential,
      fail: (step) =>
        makeTransportError(
          "credential_invalid",
          CREDENTIAL_READ_FAILURES[step],
        ),
      maxBytes: MAX_CREDENTIAL_FILE_BYTES,
      path: credentialPath,
    });
  },
);

export const encodeInvocationCredential = (credential: Uint8Array): string => {
  const copy = Buffer.from(credential);
  try {
    return copy.toString("base64url");
  } finally {
    copy.fill(0);
  }
};

const inheritedAttachmentError = () =>
  makeTransportError(
    "credential_invalid",
    "The inherited Invocation attachment is invalid or unavailable.",
  );

const inspectInheritedAttachment = (): Effect.Effect<
  Stats,
  LocalNodeTransportError
> =>
  Effect.callback((resume) => {
    inspectFileDescriptor(
      INVOCATION_ATTACHMENT_DESCRIPTOR,
      (error, metadata) => {
        resume(
          error === null
            ? Effect.succeed(metadata)
            : Effect.fail(inheritedAttachmentError()),
        );
      },
    );
  });

const readInheritedChunk = Effect.fn("LocalNodeAttachment.readChunk")(
  function* (
    buffer: Buffer,
    offset: number,
    length: number,
  ): Effect.fn.Return<number, LocalNodeTransportError> {
    return yield* Effect.callback<number, LocalNodeTransportError>((resume) => {
      readFileDescriptor(
        INVOCATION_ATTACHMENT_DESCRIPTOR,
        { buffer, length, offset },
        (error, bytesRead) => {
          resume(
            error === null
              ? Effect.succeed(bytesRead)
              : Effect.fail(inheritedAttachmentError()),
          );
        },
      );
    });
  },
);

const fillInheritedCredential = (
  buffer: Buffer,
  offset = 0,
): Effect.Effect<void, LocalNodeTransportError> =>
  offset === buffer.byteLength
    ? Effect.void
    : readInheritedChunk(buffer, offset, buffer.byteLength - offset).pipe(
        Effect.flatMap((bytesRead) =>
          bytesRead === 0
            ? Effect.fail(inheritedAttachmentError())
            : fillInheritedCredential(buffer, offset + bytesRead),
        ),
      );

const closeInheritedAttachment = (): Effect.Effect<void> =>
  Effect.callback((resume) => {
    closeFileDescriptor(INVOCATION_ATTACHMENT_DESCRIPTOR, () => {
      resume(Effect.void);
    });
  });

const readInheritedAttachmentCredential = Effect.fn(
  "LocalNodeAttachment.readCredential",
)(function* (): Effect.fn.Return<Uint8Array, LocalNodeTransportError> {
  const metadata = yield* inspectInheritedAttachment();
  if (!metadata.isFIFO()) return yield* Effect.fail(inheritedAttachmentError());
  const credential = Buffer.alloc(INVOCATION_ATTACHMENT_CREDENTIAL_BYTES);
  const extra = Buffer.alloc(1);
  return yield* Effect.gen(function* () {
    yield* fillInheritedCredential(credential);
    const extraBytes = yield* readInheritedChunk(extra, 0, 1);
    if (extraBytes !== 0) return yield* Effect.fail(inheritedAttachmentError());
    return Uint8Array.from(credential);
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        credential.fill(0);
        extra.fill(0);
      }),
    ),
  );
});

export const acquireInheritedAttachmentCredential = () =>
  Effect.acquireUseRelease(
    Effect.void,
    () =>
      readInheritedAttachmentCredential().pipe(
        Effect.timeoutOrElse({
          duration: INVOCATION_ATTACHMENT_READ_DEADLINE,
          orElse: () => Effect.fail(inheritedAttachmentError()),
        }),
      ),
    () => closeInheritedAttachment(),
  );

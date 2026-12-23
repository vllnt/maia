import { timingSafeEqual } from "node:crypto";

import {
  type LocalNodeRequestChannel,
  localNodeRequestChannel,
  type LocalNodeRequestPayload,
} from "@maiaos/protocol";

export const localNodeCredentialsMatch = (
  expected: string,
  provided: string,
): boolean => {
  const expectedBytes = Buffer.from(expected, "utf8");
  const providedBytes = Buffer.from(provided, "utf8");

  return (
    expectedBytes.byteLength === providedBytes.byteLength &&
    timingSafeEqual(expectedBytes, providedBytes)
  );
};

const invocationAttachmentMethods = new Set<LocalNodeRequestPayload["method"]>([
  "context.show",
  "session.inbox.ack",
  "session.inbox.check",
  "session.message.send",
]);

export const acceptsInvocationCredential = (
  credential: Uint8Array | undefined,
  method: LocalNodeRequestPayload["method"],
): boolean =>
  credential === undefined ||
  (credential.byteLength === 32 && invocationAttachmentMethods.has(method));

export const acceptsRequestOnChannel = (
  channel: LocalNodeRequestChannel,
  request: LocalNodeRequestPayload,
): boolean =>
  channel === "ordinary" || localNodeRequestChannel(request) === "control";

import { useMemo } from "react";

import type { Approval, LocalNodeClient } from "@maiaos/sdk";
import { Effect } from "effect";

import { readOnce, useHost } from "../../../host/index.js";
import type { Loaded } from "../../../records/index.js";
import {
  followRead,
  type ReadSink,
  type Reread,
  useReread,
} from "../decision/index.js";

/** One request as a screen shows it: loading, as the Node holds it, or why there is none (`not_found` when the Node holds no such request). */
export type ApprovalState = Loaded<Approval>;

/** Where a read of one request reports to, and what makes it read again. */
export type ApprovalSink = ReadSink<Approval>;

/** One `approval.show` as the screen's state. */
const readApproval = (
  client: LocalNodeClient,
  approvalId: string,
): Effect.Effect<ApprovalState> =>
  readOnce((options) => client.showApproval({ approvalId }, options)).pipe(
    Effect.match({
      onFailure: (fault): ApprovalState => ({ status: fault }),
      onSuccess: ({ approval }): ApprovalState => ({
        status: "ready",
        value: approval,
      }),
    }),
  );

/**
 * The program behind `useApproval`: it reports `loading`, reads the request,
 * reports what the Node answered, then reads it again each time
 * `sink.wakeups` receives an offer, until interruption ends it. It reads when
 * the person opens the request and after an answer the Node refused, and it
 * does not poll.
 */
export const followApproval = (
  client: LocalNodeClient,
  approvalId: string,
  sink: ApprovalSink,
): Effect.Effect<never> => followRead(readApproval(client, approvalId), sink);

/** One request, and the way to read it again. */
export type ApprovalRead = Reread<Approval>;

/** The request as the Node holds it, read when the component mounts and again on `reload`. */
export const useApproval = (approvalId: string): ApprovalRead => {
  const { client } = useHost();
  return useReread(
    useMemo(() => readApproval(client, approvalId), [client, approvalId]),
  );
};

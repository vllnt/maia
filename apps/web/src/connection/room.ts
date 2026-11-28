import { classifyClientError, type MaiaError } from "@maiaos/sdk";

/**
 * The Node turned a request away for lack of room that does not free within
 * moments: an account at its limit, or a machine low on disk, memory or
 * CPU. One mapping for every change and read: a page names the refusal in
 * plain words, puts the Node's own sentence under it (it names the measured
 * and required figures, so the page never parses it), and offers a manual
 * Try again; nothing asks again on its own (D-398). The Node's request
 * slots (`saturation: "admission"`) are not this: the read gate asks again
 * for those (`gate.ts`). Neither is a `saturated` answer with no kind: the
 * Node sends those for brief limits (an input channel, pending
 * interactions), so the page handles them as a busy Node.
 */

/** What a machine is low on, as the Node names it with `saturation: "host"`. */
export type HostResource = NonNullable<MaiaError["resource"]>;

export type NoRoom =
  | { readonly kind: "account" }
  | { readonly kind: "host"; readonly resource?: HostResource };

/** The two fields of the Node's refusal that say what is full, as the protocol types them. */
type Saturation = Pick<MaiaError, "resource" | "saturation">;

/**
 * The room a refusal lacks, or none when the error is no such refusal: a
 * `saturated` error names an account (`account`) or the machine (`host`,
 * with the resource it lacks). Any other kind, or none, is no such refusal.
 */
export const noRoomOf = (refusal?: Saturation): NoRoom | undefined => {
  if (refusal?.saturation === "account") return { kind: "account" };
  if (refusal?.saturation !== "host") return undefined;
  return refusal.resource === undefined
    ? { kind: "host" }
    : { kind: "host", resource: refusal.resource };
};

/** The room an SDK error's refusal lacks, from the SDK's classified error, or none for any other error. */
export const noRoomOfError = (error: unknown): NoRoom | undefined =>
  noRoomOf(classifyClientError(error, { mutation: false }));

const RESOURCE_WORDS: Readonly<Record<HostResource, string>> = {
  cpu: "CPU",
  disk: "disk space",
  memory: "memory",
};

/** The plain words for a refusal; the Node's own sentence goes under them. */
export const noRoomText = (room: NoRoom): string => {
  if (room.kind === "account")
    return "This account is at its Session limit or its vendor limit.";
  return room.resource === undefined
    ? "This machine is low on disk space, memory or CPU."
    : `This machine is low on ${RESOURCE_WORDS[room.resource]}.`;
};

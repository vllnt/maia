import { MaiaClientError } from "@maiaos/sdk";

/**
 * The Node turned a request away for lack of room that does not free within
 * moments: an account at its limit, or a machine low on disk, memory or
 * CPU. One mapping for every change and read: a page names the refusal in
 * plain words, puts the Node's own sentence under it (it names the measured
 * and required figures, so the page never parses it), and offers a manual
 * Try again. The Node's request slots (`saturation: "admission"`) are not
 * this: the read gate asks again for those (`gate.ts`). Neither is a
 * `saturated` answer with no kind: the Node sends those for brief limits
 * (an input channel, pending interactions) as well as for its host checks,
 * so the page cannot name them, and handles them as a busy Node.
 */

/** What a machine is low on, as the Node names it with `saturation: "host"`. */
export type HostResource = "cpu" | "disk" | "memory";

export type NoRoom =
  | { readonly kind: "account" }
  | { readonly kind: "host"; readonly resource?: HostResource };

const RESOURCES: ReadonlySet<string> = new Set<HostResource>([
  "cpu",
  "disk",
  "memory",
]);

const isResource = (value: string | undefined): value is HostResource =>
  value !== undefined && RESOURCES.has(value);

/**
 * One string field of the Node's error. `resource` comes with the Node's
 * coming `saturation: "host"`, before the protocol's type names it, so the
 * page reads it by name.
 */
const fieldOf = (error: object, name: string): string | undefined => {
  const value: unknown = Reflect.get(error, name);
  return typeof value === "string" ? value : undefined;
};

/**
 * The room a refusal lacks, or none when the error is no such refusal: a
 * `saturated` error names an account (`account`) or the machine (`host`,
 * with the resource when the page knows it). Any other kind, or none, is no
 * such refusal.
 */
export const noRoomOf = (remote?: {
  readonly code: string;
}): NoRoom | undefined => {
  if (remote?.code !== "saturated") return undefined;
  const saturation = fieldOf(remote, "saturation");
  if (saturation === "account") return { kind: "account" };
  if (saturation !== "host") return undefined;
  const resource = fieldOf(remote, "resource");
  return isResource(resource) ? { kind: "host", resource } : { kind: "host" };
};

/** The room an SDK error's refusal lacks, or none for any other error. */
export const noRoomOfError = (error: unknown): NoRoom | undefined =>
  error instanceof MaiaClientError ? noRoomOf(error.remoteError) : undefined;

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

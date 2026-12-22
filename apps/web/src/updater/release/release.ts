import type {
  NodeUpdateCheckResult,
  NodeUpdatePolicyGetResult,
} from "@maiaos/sdk";

import type { UpdateFailure } from "../failure";

import { formatInstant } from "./instant";

/** A failure of a read the Node answered: a refusal of the session, or another answer in its own words. */
export type Refusal = Exclude<UpdateFailure, { readonly kind: "unreachable" }>;

/** One read beside the others of a pass: its answer, or the Node's refusal of it alone. */
export type Part<TValue> =
  | { readonly failure: Refusal; readonly status: "failed" }
  | { readonly status: "ready"; readonly value: TValue };

export type UpdatePolicy = NodeUpdatePolicyGetResult["value"];

/** The three policies, in the order the page offers them. */
export const UPDATE_POLICIES = [
  "automatic",
  "notify",
  "manual",
] as const satisfies readonly UpdatePolicy[];

/** One line of a place: its label, the value in words, and the instant it names, if any. */
export type Fact = {
  readonly dateTime?: string;
  readonly key: "channel" | "checked" | "release" | "running";
  readonly label: string;
  readonly value: string;
};

/** A place whose read the Node refused: the page says so in the Node's words and shows no value. */
export type Unavailable = {
  readonly kind: "unavailable";
  readonly text: string;
  readonly title: string;
};

/**
 * How the release the updater last found compares with the version the Node
 * runs: none found yet, the same version, another version, or a version
 * found for a record whose running version the page does not know.
 */
export type ReleaseKind = "available" | "none" | "recorded" | "up-to-date";

export type AvailableDisplay =
  | Unavailable
  | {
      readonly facts: readonly Fact[];
      readonly kind: "ready";
      readonly release: ReleaseKind;
    };

export type PolicyDisplay =
  | Unavailable
  | {
      readonly kind: "ready";
      /** Set during a pause: a pause holds every update, whatever the policy. */
      readonly pauseNote?: string;
      readonly revision: string;
      /** Set when the Node could not read its policy file and applies `manual`. */
      readonly unreadableNote?: string;
      readonly value: UpdatePolicy;
    };

/** What the Version, Available and Policy places show beside one record. */
export type ReleaseDisplay = {
  readonly available: AvailableDisplay;
  readonly policy: PolicyDisplay;
  /** The lines the check adds to the Version place; none when the check failed. */
  readonly version: readonly Fact[];
};

/** What the display reads: the two answers, the pause `node.update.show` gave, and the record the places stand beside. */
export type ReleaseInput = {
  readonly check: Part<NodeUpdateCheckResult>;
  readonly pause: { readonly paused: boolean; readonly reason?: string };
  readonly policy: Part<NodeUpdatePolicyGetResult>;
  /** The updater's record: its name and recorded version. Absent when the updater lists no Node. */
  readonly record?: { readonly name: string; readonly version?: string };
};

export const POLICY_LABELS: Readonly<Record<UpdatePolicy, string>> = {
  automatic: "Automatic",
  manual: "Manual",
  notify: "Notify",
};

/** What each policy makes the updater do, as the Node documents it. */
export const POLICY_MEANINGS: Readonly<Record<UpdatePolicy, string>> = {
  automatic: "The updater installs a release when it finds one.",
  manual:
    "The updater installs nothing by itself; a person installs a release.",
  notify:
    "The updater installs nothing by itself and records the release it finds.",
};

export const UNREADABLE_NOTE =
  "The Node could not read its policy file, so it installs nothing, as Manual does. Choosing a policy writes the file again.";

const unavailable = (failure: Refusal): Unavailable => ({
  kind: "unavailable",
  text: failure.text,
  title:
    failure.kind === "denied"
      ? "Not available to this session"
      : "Not available",
});

/**
 * Whether the record is the connected Node: the check names the Node's own
 * record, and with no record listed the places speak of the connected Node.
 */
const isConnectedNode = (
  check: NodeUpdateCheckResult,
  record: ReleaseInput["record"],
) => record === undefined || record.name === check.node;

const releaseOf = (
  available: null | string,
  running: string | undefined,
): { readonly release: ReleaseKind; readonly value: string } => {
  if (available === null)
    return { release: "none", value: "None recorded yet" };
  if (running === undefined) return { release: "recorded", value: available };
  return available === running
    ? { release: "up-to-date", value: "Up to date" }
    : { release: "available", value: available };
};

const availableOf = (
  check: NodeUpdateCheckResult,
  record: ReleaseInput["record"],
): AvailableDisplay => {
  const running = isConnectedNode(check, record)
    ? check.current
    : record?.version;
  const { release, value } = releaseOf(check.available, running);
  return {
    facts: [
      { key: "release", label: "Release", value },
      check.checkedAt === null
        ? { key: "checked", label: "Checked", value: "Not checked yet" }
        : {
            dateTime: check.checkedAt,
            key: "checked",
            label: "Checked",
            value: formatInstant(check.checkedAt),
          },
    ],
    kind: "ready",
    release,
  };
};

const versionOf = (
  check: NodeUpdateCheckResult,
  record: ReleaseInput["record"],
): readonly Fact[] => [
  { key: "channel", label: "Channel", value: check.channel },
  ...(isConnectedNode(check, record)
    ? [{ key: "running", label: "Running", value: check.current } as const]
    : []),
];

const pauseNoteOf = ({
  paused,
  reason,
}: ReleaseInput["pause"]): string | undefined => {
  if (!paused) return undefined;
  const sentence =
    "Updates are paused, and a pause wins over the policy: nothing installs until updates resume.";
  return reason === undefined ? sentence : `${sentence} Reason: ${reason}`;
};

const policyOf = (
  read: NodeUpdatePolicyGetResult,
  pause: ReleaseInput["pause"],
): PolicyDisplay => {
  const pauseNote = pauseNoteOf(pause);
  return {
    kind: "ready",
    ...(pauseNote === undefined ? {} : { pauseNote }),
    revision: read.revision,
    ...(read.unreadable === true ? { unreadableNote: UNREADABLE_NOTE } : {}),
    value: read.value,
  };
};

/**
 * What the Version, Available and Policy places show, from the answers of
 * `node.update.check` and `node.update.policy.get`. Each value is the Node's:
 * a refused read leaves its place unavailable with the Node's words, and no
 * line stands for a field the Node did not give. "Up to date" means the
 * release the updater last found is the version the Node runs; the page
 * compares the connected Node's running version, or else the version the
 * updater recorded for the record, and names no comparison it cannot make.
 */
export const releaseDisplay = ({
  check,
  pause,
  policy,
  record,
}: ReleaseInput): ReleaseDisplay => ({
  available:
    check.status === "ready"
      ? availableOf(check.value, record)
      : unavailable(check.failure),
  policy:
    policy.status === "ready"
      ? policyOf(policy.value, pause)
      : unavailable(policy.failure),
  version: check.status === "ready" ? versionOf(check.value, record) : [],
});

/** What `node.update.policy.set` takes beside its command ID: the new value and the revision the page read. */
export type PolicyChange = {
  readonly revision: string;
  readonly value: UpdatePolicy;
};

const POLICY_WORDS: ReadonlySet<string> = new Set(UPDATE_POLICIES);

const isPolicy = (value: string): value is UpdatePolicy =>
  POLICY_WORDS.has(value);

/**
 * The change a press asks for: the chosen policy, under the revision of the
 * read on screen, so the Node refuses it when the policy changed since. A
 * press that names no policy (a press on the selected choice clears it) or
 * the value already set asks for nothing, and so does a place with no read.
 */
export const policyChange = (
  shown: PolicyDisplay,
  chosen: string,
): PolicyChange | undefined =>
  shown.kind === "ready" && isPolicy(chosen) && chosen !== shown.value
    ? { revision: shown.revision, value: chosen }
    : undefined;

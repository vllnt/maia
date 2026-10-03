import type {
  localNodeRequestPayloadSchema,
  SessionAttachFrame,
} from "@maiaos/sdk";

/** A Node request method or stream operation a leaf calls. */
export type TreeOperation =
  | ReturnType<typeof localNodeRequestPayloadSchema.parse>["method"]
  | SessionAttachFrame["operationId"];

/**
 * How a leaf maps to operations, declared on the leaf: one operation by
 * default; `discriminant` leaves share one operation and fix a parameter;
 * `two-phase` leaves preview then confirm; `composite` leaves add local work
 * to their operations; `local` leaves call no Node operation.
 */
export type TreeLeafKind =
  "composite" | "discriminant" | "local" | "operation" | "two-phase";

/**
 * One usage of a leaf: path words then grammar, availability (0 implemented,
 * 1 release-disabled candidate), its operations, a one-sentence summary, and
 * an optional example and declared kind.
 */
export type LeafRow = readonly [
  usage: string,
  availability: 0 | 1,
  operations: "" | readonly TreeOperation[] | TreeOperation,
  summary: string,
  extra?: {
    readonly example?: string;
    readonly kind?: Exclude<TreeLeafKind, "operation">;
  },
];

/** A group's path words and its one-sentence summary. */
export type GroupRow = readonly [path: string, summary: string];

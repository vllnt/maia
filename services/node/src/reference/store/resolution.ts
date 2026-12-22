import {
  MAX_REFERENCE_CANDIDATES,
  MIN_REFERENCE_PREFIX_LENGTH,
  type ReferenceKind,
  type ReferenceResolveResult,
  referenceResolveResultSchema,
} from "@maiaos/protocol";
import { type Effect, Schema } from "effect";

import { repositoryPathKey } from "../../project-workspace/repository/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import { HEX, KINDS, type Query, type Row } from "./rows.js";

/** `3fa9…` or `session_3fa9…` names the IDs that start with it. */
export const idPrefix = (
  kind: ReferenceKind,
  reference: string,
): string | undefined => {
  const tag = `${kind}_`;
  const digits = reference.startsWith(tag)
    ? reference.slice(tag.length)
    : reference;
  return digits.length >= MIN_REFERENCE_PREFIX_LENGTH && HEX.test(digits)
    ? `${tag}${digits}`
    : undefined;
};

export const distinct = (rows: readonly Row[]): readonly Row[] =>
  rows.filter(
    (row, index) => rows.findIndex((other) => other.id === row.id) === index,
  );

/** A matched resource; a database column may hold no label or Project. */
type Found = {
  readonly id: string;
  readonly label?: null | string;
  readonly projectId?: null | string;
};

export const resolvedFrom = (
  kind: ReferenceKind,
  row: Found,
  match: "id" | "name" | "path" | "prefix" | "selection",
): ReferenceResolveResult =>
  referenceResolveResultSchema.parse({
    id: row.id,
    kind,
    ...(typeof row.label === "string" ? { label: row.label } : {}),
    match,
    method: "reference.resolve",
    outcome: "resolved",
    ...(typeof row.projectId === "string" ? { projectId: row.projectId } : {}),
  });

export const ambiguousFrom = (
  kind: ReferenceKind,
  rows: readonly Row[],
): ReferenceResolveResult =>
  referenceResolveResultSchema.parse({
    candidates: rows.slice(0, MAX_REFERENCE_CANDIDATES).map((row) => ({
      id: row.id,
      ...(row.label === null ? {} : { label: row.label }),
    })),
    kind,
    method: "reference.resolve",
    outcome: "ambiguous",
  });

export const notFound = (
  kind: ReferenceKind,
  reference: string,
): NodeRuntimeError =>
  makeNodeRuntimeError(
    "resource_not_found",
    `No ${KINDS[kind].noun} matches '${reference}'.`,
  );

/** One answer for the rows a step matched, or none to try the next step. */
export const settle = (
  kind: ReferenceKind,
  rows: readonly Row[],
  match: "name" | "prefix",
): ReferenceResolveResult | undefined => {
  const [first] = rows;
  if (first === undefined) return undefined;
  return rows.length === 1
    ? resolvedFrom(kind, first, match)
    : ambiguousFrom(kind, rows);
};

export type Reference = Query & { readonly reference: string };

/** Every ancestor of a resolved absolute path, longest first. */
export const ancestorKeys = (path: string): readonly string[] => {
  const parts = path.split("/").filter((part) => part !== "");
  return [
    ...parts.map(
      (_, index) => `/${parts.slice(0, parts.length - index).join("/")}`,
    ),
    "/",
  ].map(repositoryPathKey);
};

const pathRowSchema = Schema.Struct({
  checkout: Schema.Number,
  depth: Schema.Number,
  name: Schema.String,
  projectId: Schema.String,
  projectName: Schema.String,
  workspaceId: Schema.NullOr(Schema.String),
});

export const decodePathRow = Schema.decodeUnknownSync(pathRowSchema);

export const noDefault = (kind: ReferenceKind): NodeRuntimeError =>
  makeNodeRuntimeError(
    "resource_not_found",
    `No registered ${KINDS[kind].noun} contains this folder and no Workspace is selected.`,
  );

export type ReferenceQuery = Query & {
  /** The caller's folder, already resolved through symbolic links. */
  readonly path?: string;
  readonly reference?: string;
};

export type ReferenceStore = {
  readonly resolve: (
    query: ReferenceQuery,
  ) => Effect.Effect<ReferenceResolveResult, NodeRuntimeError>;
};

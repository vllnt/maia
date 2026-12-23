import { MAX_REFERENCE_CANDIDATES, type ReferenceKind } from "@maiaos/protocol";
import { Schema } from "effect";

/** Where each kind lives: its table, ID and label columns and its Project. */
export const KINDS: Readonly<
  Record<
    ReferenceKind,
    {
      readonly id: string;
      readonly label: string;
      readonly noun: string;
      readonly project?: string;
      readonly table: string;
    }
  >
> = {
  connection: {
    id: "connection_id",
    label: "name",
    noun: "Connection",
    table: "connections",
  },
  container: {
    id: "container_id",
    label: "name",
    noun: "Container",
    table: "containers",
  },
  project: {
    id: "project_id",
    label: "name",
    noun: "Project",
    table: "projects",
  },
  session: {
    id: "session_id",
    label: "title",
    noun: "Session",
    project:
      "(SELECT project_id FROM workspaces WHERE workspaces.workspace_id = sessions.workspace_id)",
    table: "sessions",
  },
  workspace: {
    id: "workspace_id",
    label: "name",
    noun: "Workspace",
    project: "workspaces.project_id",
    table: "workspaces",
  },
};

const rowSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.NullOr(Schema.String),
  projectId: Schema.NullOr(Schema.String),
});

export type Row = typeof rowSchema.Type;

export const decodeRows = Schema.decodeUnknownSync(Schema.Array(rowSchema));

/** Enough rows to tell one match from more than the candidates shown. */
export const ROW_LIMIT = MAX_REFERENCE_CANDIDATES + 1;

export const HEX = /^[0-9a-f]+$/u;

export type Query = {
  readonly kind: ReferenceKind;
  readonly projectId?: string;
};

import type { LocalNodeRequestPayload } from "@maiaos/protocol";

export type MigrationRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: "migration.plan.check" }
>;

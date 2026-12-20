import type {
  PruneReport,
  UpdateResult,
  UsePlan,
} from "../../release/index.js";

export const RELEASE_SCHEMA = "maia.release/v1";

export type NodeReleaseResult =
  | (UpdateResult & {
      readonly command: "release.update";
      readonly schema: typeof RELEASE_SCHEMA;
    })
  | {
      readonly alreadyInstalled: boolean;
      readonly command: "release.install";
      readonly pruned?: PruneReport;
      readonly schema: typeof RELEASE_SCHEMA;
      readonly version: string;
    }
  | {
      readonly applied: boolean;
      readonly command: "release.use";
      readonly plan: UsePlan;
      readonly pruned?: PruneReport;
      readonly restored?: string;
      readonly schema: typeof RELEASE_SCHEMA;
    }
  | {
      readonly command: "release.status";
      readonly incomplete: readonly string[];
      readonly installed: readonly string[];
      readonly schema: typeof RELEASE_SCHEMA;
      readonly selected?: {
        readonly interpreter: string;
        readonly previous?: string;
        readonly profile: string;
        readonly version: string;
      };
      /** Updates that began and did not finish; run the same command again. */
      readonly unfinished?: readonly {
        readonly id: string;
        readonly to: string;
      }[];
    };

export const envelope = <TCommand extends string, TFields extends object>(
  command: TCommand,
  fields: TFields,
) => ({ ...fields, command, schema: RELEASE_SCHEMA }) as const;

export type RootOverride = { readonly runtimeRootOverride?: string };

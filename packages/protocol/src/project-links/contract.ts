import type { CommandReceipt } from "../command-receipt/index.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import {
  type InferRuntimeSchema,
  namedRuntimeSchema,
} from "../runtime-schema/index.js";

import {
  isProjectLinkFolderPath as isFolderPath,
  MAX_PROJECT_LINK_PATH_BYTES as maximumPathBytes,
  MAX_PROJECT_LINKS as maximumLinks,
  PROJECT_LINK_AGGREGATE_TYPE as aggregateType,
  PROJECT_LINK_SCHEMA_VERSION as schemaVersion,
  projectLinkChangeEffectSchema,
  projectLinkRecordEffectSchema,
  projectLinksChangeConfirmParametersEffectSchema,
  projectLinksChangeConfirmResultEffectSchema,
  projectLinksChangePreviewParametersEffectSchema,
  projectLinksChangePreviewResultEffectSchema,
  projectLinksListParametersEffectSchema,
  projectLinksListResultEffectSchema,
  projectLinkTargetEffectSchema,
} from "./effect-schema.js";

export const projectLinksListParametersSchema = makeEffectRuntimeSchema(
  projectLinksListParametersEffectSchema,
);
export type ProjectLinksListParameters = InferRuntimeSchema<
  typeof projectLinksListParametersSchema
>;

export type ProjectLinksListResult = ProjectLinksListParameters & {
  readonly items: readonly ProjectLinkRecord[];
  readonly method: "project.links.list";
};
export const projectLinksListResultSchema =
  namedRuntimeSchema<ProjectLinksListResult>()(
    makeEffectRuntimeSchema(projectLinksListResultEffectSchema),
  );

export const projectLinksChangePreviewParametersSchema =
  makeEffectRuntimeSchema(projectLinksChangePreviewParametersEffectSchema);
export type ProjectLinksChangePreviewParameters = InferRuntimeSchema<
  typeof projectLinksChangePreviewParametersSchema
>;

export type ProjectLinksChangePreviewResult =
  ProjectLinksChangeConfirmParameters & {
    readonly actorId: string;
    readonly current?: ProjectLinkRecord | undefined;
    readonly expiresAt: string;
    readonly issuedAt: string;
    readonly method: "project.links.change.preview";
  };
export const projectLinksChangePreviewResultSchema =
  namedRuntimeSchema<ProjectLinksChangePreviewResult>()(
    makeEffectRuntimeSchema(projectLinksChangePreviewResultEffectSchema),
  );

export const projectLinksChangeConfirmParametersSchema =
  makeEffectRuntimeSchema(projectLinksChangeConfirmParametersEffectSchema);
export type ProjectLinksChangeConfirmParameters = InferRuntimeSchema<
  typeof projectLinksChangeConfirmParametersSchema
>;

export type ProjectLinksChangeConfirmResult = {
  readonly actorId: string;
  readonly commandId: string;
  readonly delivery: "duplicate" | "new";
  readonly inputDigest: string;
  readonly kind: ProjectLinkChange["kind"];
  readonly link: ProjectLinkRecord;
  readonly method: "project.links.change.confirm";
  readonly receipt: CommandReceipt;
};
export const projectLinksChangeConfirmResultSchema =
  namedRuntimeSchema<ProjectLinksChangeConfirmResult>()(
    makeEffectRuntimeSchema(projectLinksChangeConfirmResultEffectSchema),
  );

export const projectLinkTargetSchema = makeEffectRuntimeSchema(
  projectLinkTargetEffectSchema,
);
export type ProjectLinkTarget = InferRuntimeSchema<
  typeof projectLinkTargetSchema
>;

export const projectLinkRecordSchema = makeEffectRuntimeSchema(
  projectLinkRecordEffectSchema,
);
export type ProjectLinkRecord = InferRuntimeSchema<
  typeof projectLinkRecordSchema
>;

export const projectLinkChangeSchema = makeEffectRuntimeSchema(
  projectLinkChangeEffectSchema,
);
export type ProjectLinkChange = InferRuntimeSchema<
  typeof projectLinkChangeSchema
>;

/** Public declarations stay independent of the private Effect schema module. */
export const MAX_PROJECT_LINKS: number = maximumLinks;
export const MAX_PROJECT_LINK_PATH_BYTES: number = maximumPathBytes;
export const PROJECT_LINK_AGGREGATE_TYPE: "project_link" = aggregateType;
export const PROJECT_LINK_SCHEMA_VERSION: "maia.project-link/v1" =
  schemaVersion;
/** Whether `value` is a folder path a link may hold: absolute, normal form, not the root. */
export const isProjectLinkFolderPath: (value: string) => boolean = isFolderPath;

/** The Project link requests, as the Node API takes them. */
export type ProjectLinksRequestPayload =
  | {
      readonly method: "project.links.change.confirm";
      readonly parameters: ProjectLinksChangeConfirmParameters;
    }
  | {
      readonly method: "project.links.change.preview";
      readonly parameters: ProjectLinksChangePreviewParameters;
    }
  | {
      readonly method: "project.links.list";
      readonly parameters: ProjectLinksListParameters;
    };
/** The Project link results, as the Node API answers them. */
export type ProjectLinksResultPayload =
  | ProjectLinksChangeConfirmResult
  | ProjectLinksChangePreviewResult
  | ProjectLinksListResult;

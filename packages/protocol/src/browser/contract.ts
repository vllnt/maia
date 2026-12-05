import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  browserActParametersEffectSchema,
  browserActResultEffectSchema,
  browserCloseParametersEffectSchema,
  browserCloseResultEffectSchema,
  browserContextEffectSchema,
  browserImageEffectSchema,
  browserNavigateParametersEffectSchema,
  browserNavigateResultEffectSchema,
  browserOpenParametersEffectSchema,
  browserOpenResultEffectSchema,
  browserPageEffectSchema,
  browserScreenshotParametersEffectSchema,
  browserScreenshotResultEffectSchema,
  browserSnapshotParametersEffectSchema,
  browserSnapshotResultEffectSchema,
} from "./effect-schema.js";

export const browserOpenParametersSchema = makeEffectRuntimeSchema(
  browserOpenParametersEffectSchema,
);
export type BrowserOpenParameters = InferRuntimeSchema<
  typeof browserOpenParametersSchema
>;

export const browserOpenResultSchema = makeEffectRuntimeSchema(
  browserOpenResultEffectSchema,
);
export type BrowserOpenResult = InferRuntimeSchema<
  typeof browserOpenResultSchema
>;

export const browserNavigateParametersSchema = makeEffectRuntimeSchema(
  browserNavigateParametersEffectSchema,
);
export type BrowserNavigateParameters = InferRuntimeSchema<
  typeof browserNavigateParametersSchema
>;

export const browserNavigateResultSchema = makeEffectRuntimeSchema(
  browserNavigateResultEffectSchema,
);
export type BrowserNavigateResult = InferRuntimeSchema<
  typeof browserNavigateResultSchema
>;

export const browserSnapshotParametersSchema = makeEffectRuntimeSchema(
  browserSnapshotParametersEffectSchema,
);
export type BrowserSnapshotParameters = InferRuntimeSchema<
  typeof browserSnapshotParametersSchema
>;

export const browserSnapshotResultSchema = makeEffectRuntimeSchema(
  browserSnapshotResultEffectSchema,
);
export type BrowserSnapshotResult = InferRuntimeSchema<
  typeof browserSnapshotResultSchema
>;

export const browserActParametersSchema = makeEffectRuntimeSchema(
  browserActParametersEffectSchema,
);
export type BrowserActParameters = InferRuntimeSchema<
  typeof browserActParametersSchema
>;

export const browserActResultSchema = makeEffectRuntimeSchema(
  browserActResultEffectSchema,
);
export type BrowserActResult = InferRuntimeSchema<
  typeof browserActResultSchema
>;

export const browserScreenshotParametersSchema = makeEffectRuntimeSchema(
  browserScreenshotParametersEffectSchema,
);
export type BrowserScreenshotParameters = InferRuntimeSchema<
  typeof browserScreenshotParametersSchema
>;

export const browserScreenshotResultSchema = makeEffectRuntimeSchema(
  browserScreenshotResultEffectSchema,
);
export type BrowserScreenshotResult = InferRuntimeSchema<
  typeof browserScreenshotResultSchema
>;

export const browserCloseParametersSchema = makeEffectRuntimeSchema(
  browserCloseParametersEffectSchema,
);
export type BrowserCloseParameters = InferRuntimeSchema<
  typeof browserCloseParametersSchema
>;

export const browserCloseResultSchema = makeEffectRuntimeSchema(
  browserCloseResultEffectSchema,
);
export type BrowserCloseResult = InferRuntimeSchema<
  typeof browserCloseResultSchema
>;

export const browserPageSchema = makeEffectRuntimeSchema(
  browserPageEffectSchema,
);
export type BrowserPage = InferRuntimeSchema<typeof browserPageSchema>;

export const browserContextSchema = makeEffectRuntimeSchema(
  browserContextEffectSchema,
);
export type BrowserContext = InferRuntimeSchema<typeof browserContextSchema>;

export const browserImageSchema = makeEffectRuntimeSchema(
  browserImageEffectSchema,
);
export type BrowserImage = InferRuntimeSchema<typeof browserImageSchema>;

/** Each browser operation's parameters, by operation ID. */
type ParametersByMethod = {
  readonly "browser.act": BrowserActParameters;
  readonly "browser.close": BrowserCloseParameters;
  readonly "browser.navigate": BrowserNavigateParameters;
  readonly "browser.open": BrowserOpenParameters;
  readonly "browser.screenshot": BrowserScreenshotParameters;
  readonly "browser.snapshot": BrowserSnapshotParameters;
};

/** Any browser operation's request: its method and that method's parameters. */
export type BrowserRequestPayload = {
  [M in keyof ParametersByMethod]: {
    readonly method: M;
    readonly parameters: ParametersByMethod[M];
  };
}[keyof ParametersByMethod];

/** What any browser operation answers. */
export type BrowserResult =
  | BrowserActResult
  | BrowserCloseResult
  | BrowserNavigateResult
  | BrowserOpenResult
  | BrowserScreenshotResult
  | BrowserSnapshotResult;

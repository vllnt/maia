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
  browserPreviewEffectSchema,
  browserPreviewStartParametersEffectSchema,
  browserPreviewStartResultEffectSchema,
  browserPreviewStopParametersEffectSchema,
  browserPreviewStopResultEffectSchema,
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

export const browserPreviewStartParametersSchema = makeEffectRuntimeSchema(
  browserPreviewStartParametersEffectSchema,
);
export type BrowserPreviewStartParameters = InferRuntimeSchema<
  typeof browserPreviewStartParametersSchema
>;

export const browserPreviewStartResultSchema = makeEffectRuntimeSchema(
  browserPreviewStartResultEffectSchema,
);
export type BrowserPreviewStartResult = InferRuntimeSchema<
  typeof browserPreviewStartResultSchema
>;

export const browserPreviewStopParametersSchema = makeEffectRuntimeSchema(
  browserPreviewStopParametersEffectSchema,
);
export type BrowserPreviewStopParameters = InferRuntimeSchema<
  typeof browserPreviewStopParametersSchema
>;

export const browserPreviewStopResultSchema = makeEffectRuntimeSchema(
  browserPreviewStopResultEffectSchema,
);
export type BrowserPreviewStopResult = InferRuntimeSchema<
  typeof browserPreviewStopResultSchema
>;

/** Every browser request the Node API takes: its method and parameters. */
export type BrowserRequestPayload =
  | {
      readonly method: "browser.act";
      readonly parameters: BrowserActParameters;
    }
  | {
      readonly method: "browser.close";
      readonly parameters: BrowserCloseParameters;
    }
  | {
      readonly method: "browser.navigate";
      readonly parameters: BrowserNavigateParameters;
    }
  | {
      readonly method: "browser.open";
      readonly parameters: BrowserOpenParameters;
    }
  | {
      readonly method: "browser.preview.start";
      readonly parameters: BrowserPreviewStartParameters;
    }
  | {
      readonly method: "browser.preview.stop";
      readonly parameters: BrowserPreviewStopParameters;
    }
  | {
      readonly method: "browser.screenshot";
      readonly parameters: BrowserScreenshotParameters;
    }
  | {
      readonly method: "browser.snapshot";
      readonly parameters: BrowserSnapshotParameters;
    };

export const browserPreviewSchema = makeEffectRuntimeSchema(
  browserPreviewEffectSchema,
);
export type BrowserPreview = InferRuntimeSchema<typeof browserPreviewSchema>;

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

/** What any browser operation answers. */
export type BrowserResult =
  | BrowserActResult
  | BrowserCloseResult
  | BrowserNavigateResult
  | BrowserOpenResult
  | BrowserPreviewStartResult
  | BrowserPreviewStopResult
  | BrowserScreenshotResult
  | BrowserSnapshotResult;

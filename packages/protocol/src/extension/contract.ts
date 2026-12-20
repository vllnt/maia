import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import { extensionManifestEffectSchema } from "./effect-schema.js";

/**
 * A static extension's manifest: its id (`<publisher>.<name>`), title,
 * description and the views it declares, each a `.json` file in its folder
 * other than the manifest. Parsing fails on any other key.
 */
export const extensionManifestSchema = makeEffectRuntimeSchema(
  extensionManifestEffectSchema,
);
export type ExtensionManifest = InferRuntimeSchema<
  typeof extensionManifestSchema
>;

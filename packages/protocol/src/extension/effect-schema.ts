import * as Schema from "effect/Schema";

import { EXTENSION_ID, isViewPath } from "./findings.js";

const text = Schema.String.check(Schema.isMinLength(1));

/** The manifest an extension's `extension.json` holds, and nothing else. */
export const extensionManifestEffectSchema = Schema.Struct({
  description: text,
  id: Schema.String.check(Schema.isPattern(EXTENSION_ID)),
  title: text,
  views: Schema.Array(Schema.String.check(Schema.makeFilter(isViewPath))).check(
    Schema.isMinLength(1),
  ),
});

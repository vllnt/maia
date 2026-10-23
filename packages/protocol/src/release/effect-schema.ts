import * as Schema from "effect/Schema";

import { RELEASE_CHANNELS } from "./version.js";

export const releaseChannelEffectSchema = Schema.Literals(RELEASE_CHANNELS);

import { sessionUsageLimitSchema } from "@maiaos/protocol";
import { Schema } from "effect";

import type { StoredSession } from "../../projection/index.js";

const decodeLabels = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
);

export const parentProjection = (
  parentSessionId: null | string,
): Pick<StoredSession, "parentSessionId"> =>
  parentSessionId === null ? {} : { parentSessionId };

export const labelsProjection = (labelsJson: null | string) =>
  labelsJson === null ? {} : { labels: decodeLabels(labelsJson) };

const decodeUsageLimit = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

export const usageLimitProjection = (json: null | string) =>
  json === null
    ? {}
    : { usageLimit: sessionUsageLimitSchema.parse(decodeUsageLimit(json)) };

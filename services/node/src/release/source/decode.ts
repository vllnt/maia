import { Schema } from "effect";

const distributionTagsSchema = Schema.Record(Schema.String, Schema.String);

const releaseSchema = Schema.Struct({
  assets: Schema.Array(
    Schema.Struct({ name: Schema.String, url: Schema.String }),
  ),
});

export const decodeDistributionTags = Schema.decodeUnknownEffect(
  Schema.fromJsonString(distributionTagsSchema),
);

export const decodeRelease = Schema.decodeUnknownEffect(
  Schema.fromJsonString(releaseSchema),
);

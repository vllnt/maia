import { it } from "@effect/vitest";
import { parseMaiaConfig } from "@maiaos/agent/config";
import {
  MAX_TURN_ATTACHMENT_BYTES,
  TURN_ATTACHMENT_MEDIA_TYPES,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { CurrentNodeSettings, defaultNodeSettings } from "../settings/index.js";

import {
  defaultTurnAttachmentLimits,
  readTurnAttachmentLimits,
} from "./turn-attachments.js";

const FILE = "/srv/maia/config.toml";

describe("turn attachment settings", () => {
  it.effect("defaults to the protocol ceiling and every listed type", () =>
    Effect.gen(function* () {
      expect(yield* readTurnAttachmentLimits).toEqual(
        defaultTurnAttachmentLimits,
      );
      expect(defaultTurnAttachmentLimits.maxBytes).toBe(
        MAX_TURN_ATTACHMENT_BYTES,
      );
    }),
  );
  it("keeps the schema's defaults and its list of types equal to the protocol's", () => {
    expect(defaultNodeSettings.turnAttachmentMaxBytes).toBe(
      MAX_TURN_ATTACHMENT_BYTES,
    );
    expect(defaultNodeSettings.turnAttachmentTypes).toBe(
      TURN_ATTACHMENT_MEDIA_TYPES.join(","),
    );
    TURN_ATTACHMENT_MEDIA_TYPES.forEach((type) => {
      expect(
        parseMaiaConfig({
          file: FILE,
          text: `[node]\nturn_attachment_types = "${type}"\n`,
        }).node.turnAttachmentTypes,
      ).toBe(type);
    });
    expect(() =>
      parseMaiaConfig({
        file: FILE,
        text: `[node]\nturn_attachment_max_bytes = ${String(MAX_TURN_ATTACHMENT_BYTES + 1)}\n`,
      }),
    ).toThrow(/turn_attachment_max_bytes/u);
  });
  it.effect(
    "reads the size cap and the allow-list from the node settings, each type once in the protocol's order",
    () =>
      Effect.gen(function* () {
        expect(
          yield* readTurnAttachmentLimits.pipe(
            Effect.provideService(CurrentNodeSettings, {
              ...defaultNodeSettings,
              turnAttachmentMaxBytes: 1024,
              turnAttachmentTypes: " image/png , image/gif,image/png ",
            }),
          ),
        ).toEqual({ maxBytes: 1024, mediaTypes: ["image/gif", "image/png"] });
      }),
  );
});

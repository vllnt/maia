import { it } from "@effect/vitest";
import { teamWorkspaceBootstrapPreviewResultSchema } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import {
  applyParametersFor,
  codeOf,
  confirmationFor,
  previewParameters,
  sendConfirmation,
  startBootstrapService,
} from "../testing/bootstrap-service.js";

import { executeTeamWorkspaceRequest } from "./request.js";

describe("bearer-only requests", () => {
  it.effect("answers the missing service with a typed error", () =>
    Effect.gen(function* () {
      expect(
        yield* codeOf(
          executeTeamWorkspaceRequest(undefined, {
            method: "team-workspace.bootstrap.preview",
            parameters: previewParameters,
          }),
        ),
      ).toBe("bootstrap_authority_unavailable");
    }),
  );

  it.effect("routes both methods to the service", () =>
    Effect.gen(function* () {
      const node = yield* startBootstrapService();

      const preview = teamWorkspaceBootstrapPreviewResultSchema.parse(
        yield* executeTeamWorkspaceRequest(node.service, {
          method: "team-workspace.bootstrap.preview",
          parameters: previewParameters,
        }),
      );
      sendConfirmation(node.channel, confirmationFor(preview));
      const applied = yield* executeTeamWorkspaceRequest(node.service, {
        method: "team-workspace.bootstrap.apply",
        parameters: applyParametersFor(preview),
      });

      expect(applied).toMatchObject({
        delivery: "new",
        userId: preview.userId,
      });
    }),
  );
});

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { GhWriteFailure, type GhWriteReason } from "../../github/host/index.js";
import { makeFakeCodeHost } from "../../testing/seeds/index.js";

import {
  codeHostFailure,
  findOpenPull,
  readAuthor,
  readRepository,
} from "./code-host.js";

describe("the code host a ship reads and writes", () => {
  it("names each refusal by its step and its fix, never the code host's own text", () => {
    const cases: readonly (readonly [GhWriteReason, string, boolean])[] = [
      ["signed_out", "configuration_invalid", false],
      ["host_authority_off", "configuration_invalid", false],
      ["forbidden", "authentication_failed", false],
      ["not_found", "resource_not_found", false],
      ["rate_limited", "repository_unavailable", true],
      ["unavailable", "repository_unavailable", true],
      ["conflict", "storage_conflict", false],
      ["rejected", "storage_conflict", false],
    ];
    cases.forEach(([reason, code, retryable]) => {
      const error = codeHostFailure("Opening the pull request")(
        new GhWriteFailure({ reason }),
      );
      expect(error).toMatchObject({ code, retryable });
      expect(error.message).toMatch(/^Opening the pull request failed: /u);
    });
  });

  it.effect(
    "reads the default branch, the allowed methods and the open pull request from the branch",
    () =>
      Effect.gen(function* () {
        const host = makeFakeCodeHost();
        host.state.allowed = { merge: false, rebase: false, squash: false };
        expect(yield* readRepository(host.rest, "acme/app")).toEqual({
          allowedMethods: ["merge"],
          defaultBranch: "main",
        });
        expect(
          (yield* findOpenPull(host.rest, "acme/app", "maia/workspace_01"))
            ._tag,
        ).toBe("None");
        expect(host.state.calls.at(-1)?.path).toBe(
          "repos/acme/app/pulls?head=acme%3Amaia%2Fworkspace_01&state=open&per_page=2",
        );
      }),
  );

  it.effect("authors a commit as the account's private address", () =>
    Effect.gen(function* () {
      expect(yield* readAuthor(makeFakeCodeHost().rest)).toEqual({
        email: "1+octo@users.noreply.github.com",
        name: "Octo",
      });
    }),
  );

  it.effect("refuses an answer it cannot read", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        readRepository(() => Effect.succeed("{}"), "acme/app"),
      );
      expect(error.code).toBe("repository_unavailable");
    }),
  );
});

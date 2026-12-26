import { Effect } from "effect";

import {
  BRANCH,
  COMMITTED,
  type FakePull,
  makeShipFixture,
  OPERATOR,
  REPOSITORY,
  type ShipFixture,
} from "../../testing/seeds/index.js";
import type { ShipInput } from "../contract.js";
import { previewMerge } from "../merge.js";

export const OPEN: FakePull = {
  base: "main",
  body: "",
  draft: false,
  head: BRANCH,
  headRevision: COMMITTED,
  number: 7,
  state: "open",
  title: "Fix the login page",
};

export const withPull = (pull: Partial<FakePull> = {}) =>
  makeShipFixture().pipe(
    Effect.tap((fixture) =>
      Effect.sync(() => {
        fixture.codeHost.state.pulls.set(7, { ...OPEN, ...pull });
      }),
    ),
  );

export const preview = (
  fixture: ShipFixture,
  input: Partial<ShipInput<"pr.merge.preview">> = {},
) =>
  previewMerge(fixture.services, OPERATOR, {
    commandId: "command_merge",
    number: 7,
    repository: REPOSITORY,
    ...input,
  });

export const confirmationOf = (
  previewed: Effect.Success<ReturnType<typeof previewMerge>>,
): ShipInput<"pr.merge.confirm"> => ({
  commandId: previewed.commandId,
  headRevision: previewed.headRevision,
  inputDigest: previewed.inputDigest,
  mergeMethod: previewed.mergeMethod,
  number: previewed.number,
  proof: previewed.proof,
  repository: previewed.repository,
  validUntil: previewed.validUntil,
});

export const merges = (fixture: ShipFixture) =>
  fixture.codeHost.state.calls.filter(({ method }) => method === "PUT");

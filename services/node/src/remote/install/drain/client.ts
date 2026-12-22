import type {
  HoldPlaceConfirmParameters,
  HoldPlacePreviewParameters,
  HoldReleaseConfirmParameters,
  HoldReleasePreviewParameters,
} from "@maiaos/protocol";
import { Effect } from "effect";

import type {
  RUNNING_SESSION_STATES as RUNNING_STATES,
  TRANSITIONAL_SESSION_STATES as TRANSITIONAL_STATES,
} from "../../../node-update/idle/index.js";
import { RemoteInstallError } from "../step/index.js";

export const PAGE = 100;

export type Confirmation = {
  readonly inputDigest: string;
  readonly proof: string;
};
type Options = { readonly messageId: string };
type Call<TParameters, TResult> = (
  parameters: TParameters,
  options: Options,
) => Effect.Effect<TResult, unknown>;
type Listed = { readonly items: readonly { readonly id: string }[] };
type Page = Listed & { readonly nextCursor?: string };

/** The Node operations a drain uses, as the bridge's client offers them. */
export type DrainClient = {
  readonly confirmHoldPlace: Call<
    HoldPlaceConfirmParameters,
    { readonly hold: { readonly id: string; readonly revision: string } }
  >;
  readonly confirmHoldRelease: Call<HoldReleaseConfirmParameters, unknown>;
  readonly listHolds: Call<
    {
      readonly afterCursor?: string;
      readonly limit: number;
      readonly state: "active";
    },
    Page
  >;
  readonly listProjects: Call<{ readonly limit: number }, Page>;
  readonly listSessions: Call<
    {
      readonly afterCursor?: string;
      readonly limit: number;
      readonly states: readonly (
        (typeof RUNNING_STATES)[number] | (typeof TRANSITIONAL_STATES)[number]
      )[];
    },
    Page
  >;
  readonly listTurnQueue: Call<
    { readonly sessionId: string },
    { readonly activeTurn?: unknown; readonly queue: readonly unknown[] }
  >;
  readonly previewHoldPlace: Call<
    HoldPlacePreviewParameters,
    Confirmation & { readonly holdId: string }
  >;
  readonly previewHoldRelease: Call<HoldReleasePreviewParameters, Confirmation>;
};

export const drainFailure = (message: string, detail?: string) =>
  new RemoteInstallError({
    code: "step_failed",
    ...(detail === undefined ? {} : { detail }),
    message,
  });

export const asDrainFailure = (message: string) => (): RemoteInstallError =>
  drainFailure(message);

/** Every ID a paged listing returns; a failed page fails the whole read. */
export const collectIds = (
  page: (cursor: string | undefined) => Effect.Effect<Page, unknown>,
  cursor?: string,
  seen: readonly string[] = [],
): Effect.Effect<readonly string[], unknown> =>
  page(cursor).pipe(
    Effect.flatMap((result) => {
      const ids = [...seen, ...result.items.map((item) => item.id)];
      return result.nextCursor === undefined
        ? Effect.succeed(ids)
        : collectIds(page, result.nextCursor, ids);
    }),
  );

export const withCursor = (cursor: string | undefined) =>
  cursor === undefined ? {} : { afterCursor: cursor };

/** Runs `use` on a client; every call may use a connection of its own. */
export type OpenClient = <TValue>(
  use: (client: DrainClient) => Effect.Effect<TValue, unknown>,
) => Effect.Effect<TValue, unknown>;

/**
 * A client whose every call opens its own connection. A retry or a lookup
 * after a dropped connection then reaches the Node again, with the same
 * confirmation and command ID, instead of calling a closed client.
 */
export const reconnecting = (open: OpenClient): DrainClient => ({
  confirmHoldPlace: (parameters, options) =>
    open((client) => client.confirmHoldPlace(parameters, options)),
  confirmHoldRelease: (parameters, options) =>
    open((client) => client.confirmHoldRelease(parameters, options)),
  listHolds: (parameters, options) =>
    open((client) => client.listHolds(parameters, options)),
  listProjects: (parameters, options) =>
    open((client) => client.listProjects(parameters, options)),
  listSessions: (parameters, options) =>
    open((client) => client.listSessions(parameters, options)),
  listTurnQueue: (parameters, options) =>
    open((client) => client.listTurnQueue(parameters, options)),
  previewHoldPlace: (parameters, options) =>
    open((client) => client.previewHoldPlace(parameters, options)),
  previewHoldRelease: (parameters, options) =>
    open((client) => client.previewHoldRelease(parameters, options)),
});

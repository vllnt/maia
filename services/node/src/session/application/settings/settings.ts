import {
  EXECUTOR_IDS,
  type Session,
  type SessionSettingsSetParameters,
  type SessionSettingsSetResult,
  type SessionSwitchConfirmResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
type SettingsCommand = {
  readonly actorId: string;
  readonly commandId: string;
  readonly method: "session.settings.set" | "session.switch.confirm";
  readonly requestDigest: string;
};

type SettingsInput = {
  readonly actorId: string;
  readonly parameters: SessionSettingsSetParameters;
  readonly requestDigest: string;
};

export type SessionSettingsServices = {
  readonly database: {
    readonly findCommand: (
      command: SettingsCommand,
    ) => Effect.Effect<unknown, NodeRuntimeError>;
    readonly readSessionRuntimeSettings: (sessionId: string) => Effect.Effect<
      {
        readonly executor?: Session["executor"];
        readonly revision: string;
        readonly useDefaultEffort?: true;
      },
      NodeRuntimeError
    >;
    readonly setSessionSettings: (
      input: SettingsInput,
    ) => Effect.Effect<SessionSettingsSetResult, NodeRuntimeError>;
    readonly switchSessionModel: (
      input: SettingsInput,
    ) => Effect.Effect<SessionSwitchConfirmResult, NodeRuntimeError>;
  };
  readonly verifyModelDefault?: (
    connectionId: string,
    model: string | undefined,
    sessionId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
};

/** A reset on a native thread needs a concrete default the account can supply. */
const verifyEffortClear = Effect.fn("Session.verifyEffortClear")(function* (
  { database, verifyModelDefault }: SessionSettingsServices,
  parameters: SessionSettingsSetParameters,
) {
  const { executor, revision, useDefaultEffort } =
    yield* database.readSessionRuntimeSettings(parameters.sessionId);
  if (
    revision !== parameters.expectedRevision ||
    executor?.kind !== EXECUTOR_IDS.codex ||
    (parameters.effort !== null && useDefaultEffort !== true)
  )
    return;
  if (verifyModelDefault === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "The Node cannot verify the model's default effort.",
      ),
    );
  yield* verifyModelDefault(
    executor.connectionId,
    parameters.model ?? executor.model,
    parameters.sessionId,
  );
});

export const setSessionSettingsRequest = Effect.fn("Session.setSettings")(
  function* (
    services: SessionSettingsServices,
    parameters: SessionSettingsSetParameters,
    {
      actorId,
      requestDigest,
    }: { readonly actorId: string; readonly requestDigest: string },
  ) {
    const { database } = services;
    const command: SettingsCommand = {
      actorId,
      commandId: parameters.commandId,
      method: "session.settings.set",
      requestDigest,
    };
    if (
      (parameters.effort === null ||
        (parameters.model !== undefined && parameters.effort === undefined)) &&
      (yield* database.findCommand(command)) === undefined
    )
      yield* verifyEffortClear(services, parameters);
    return yield* database.setSessionSettings({ ...command, parameters });
  },
);

/**
 * An in-place switch of the model alone, on the same account:
 * `requirePreview` checks the
 * switch's preview (its proof, deadline and revision), then the model
 * changes from the Session's next turn with no restart. A retry of a switch
 * already made replays it without the check, as a confirmation does.
 */
export const confirmModelSwitch = Effect.fn("Session.confirmModelSwitch")(
  function* (
    services: SessionSettingsServices,
    parameters: SessionSettingsSetParameters,
    {
      actorId,
      requestDigest,
      requirePreview,
    }: {
      readonly actorId: string;
      readonly requestDigest: string;
      readonly requirePreview: Effect.Effect<void, NodeRuntimeError>;
    },
  ) {
    const { database } = services;
    const made = yield* database.findCommand({
      actorId,
      commandId: parameters.commandId,
      method: "session.switch.confirm",
      requestDigest,
    });
    if (made === undefined) {
      yield* requirePreview;
      yield* verifyEffortClear(services, parameters);
    }
    return yield* database.switchSessionModel({
      actorId,
      parameters,
      requestDigest,
    });
  },
);

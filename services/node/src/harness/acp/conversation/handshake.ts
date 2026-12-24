import {
  PROTOCOL_VERSION,
  type SessionConfigOption,
} from "@agentclientprotocol/sdk";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  makeProcessExitError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import type { ManagedOrdinaryProcess } from "../../../runtime/process/resource/index.js";
import type { AcpEntry } from "../../acp-entry/index.js";

import type { AcpPeer } from "./client.js";
import {
  failOnEnd,
  type Fatal,
  modeOptionValue,
  observedMode,
  type OpenedSession,
  type OpenInput,
  openSession,
  selectOf,
  setSelectOption,
  type State,
  untilFatal,
} from "./state.js";
import { signInError } from "./turn.js";
import { readModeFailure, readModeRefusal } from "./updates.js";

type ReadModeCheck = OpenedSession & { readonly state: State };

type ConfigModeSpec = {
  readonly configId: string;
  readonly modeId: string;
  readonly options: readonly SessionConfigOption[];
  readonly sessionId: string;
  readonly state: State;
};

const confirmConfigReadMode = (
  peer: AcpPeer,
  entry: AcpEntry,
  { configId, modeId, options, sessionId, state }: ConfigModeSpec,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.gen(function* () {
    state.observedMode = undefined;
    yield* setSelectOption(peer, sessionId, {
      configId,
      force: true,
      label: `The ${entry.id} executor read mode`,
      options,
      value: modeId,
    }).pipe(Effect.mapError((e) => readModeFailure(entry, modeId, e.message)));
    const seen = observedMode(state);
    if (seen !== undefined && seen !== modeId)
      return yield* Effect.fail(
        readModeFailure(entry, modeId, `it switched to '${seen}'`),
      );
  });

const confirmLegacyReadMode = (
  peer: AcpPeer,
  entry: AcpEntry,
  {
    modeId,
    sessionId,
    state,
  }: {
    readonly modeId: string;
    readonly sessionId: string;
    readonly state: State;
  },
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.gen(function* () {
    state.observedMode = undefined;
    yield* peer
      .request("session/set_mode", { modeId, sessionId })
      .pipe(Effect.mapError((e) => readModeFailure(entry, modeId, e.message)));
    if (observedMode(state) !== modeId)
      return yield* Effect.fail(
        readModeFailure(entry, modeId, "the agent did not confirm the mode"),
      );
  });

const readModeHeld = (
  entry: AcpEntry,
  modeId: string,
  { configOptions, modes, state }: ReadModeCheck,
): boolean => {
  const configMode = modeOptionValue(entry, configOptions);
  const current = state.observedMode ?? configMode ?? modes?.currentModeId;
  return (
    current === modeId &&
    (configMode === undefined || configMode === modeId) &&
    (modes?.currentModeId === undefined || modes.currentModeId === modeId)
  );
};

const offersConfigMode = (
  entry: AcpEntry,
  modeId: string,
  options: ReadModeCheck["configOptions"],
): options is readonly SessionConfigOption[] => {
  const id = entry.configOptions?.modeId;
  return (
    id !== undefined &&
    Array.isArray(options) &&
    selectOf(options, (o) => o.id === id)?.values.includes(modeId) === true
  );
};

/**
 * Verifies the session holds the entry's read mode across both config-option
 * and legacy mode channels, deciding from the latest observed mode and
 * requiring confirmation before arming the mode watcher (F1, F2).
 */
export const confirmReadMode = (
  peer: AcpPeer,
  entry: AcpEntry,
  check: ReadModeCheck,
): Effect.Effect<void, NodeRuntimeError> => {
  if (entry.readMode === "unenforced")
    return Effect.fail(readModeRefusal(entry));
  const { modeId } = entry.readMode;
  const { configOptions, modes, sessionId, state } = check;
  const hasConfig = offersConfigMode(entry, modeId, configOptions);
  const hasLegacy =
    modes?.availableModes.some(({ id }) => id === modeId) === true;
  if (!hasConfig && !hasLegacy)
    return Effect.fail(
      readModeFailure(entry, modeId, "the agent does not offer it"),
    );
  if (readModeHeld(entry, modeId, check)) return Effect.void;
  if (hasConfig && entry.configOptions?.modeId !== undefined)
    return confirmConfigReadMode(peer, entry, {
      configId: entry.configOptions.modeId,
      modeId,
      options: configOptions,
      sessionId,
      state,
    });
  return confirmLegacyReadMode(peer, entry, { modeId, sessionId, state });
};

/** `initialize`, offering no file system or terminal, on the protocol version Maia speaks. */
const initialize = Effect.fn("Acp.initialize")(function* (
  peer: AcpPeer,
  entry: AcpEntry,
) {
  const initialized = yield* peer.request("initialize", {
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
    },
    protocolVersion: PROTOCOL_VERSION,
  });
  if (initialized.protocolVersion === PROTOCOL_VERSION) return initialized;
  return yield* Effect.fail(
    makeNodeRuntimeError(
      "configuration_invalid",
      `The ${entry.label} CLI speaks ACP version ${String(initialized.protocolVersion)}; Maia speaks ${String(PROTOCOL_VERSION)}.`,
    ),
  );
});

/** The entry's `authenticate` call: the CLI reads its own cached credentials. */
const authenticate = (peer: AcpPeer, { authentication }: AcpEntry) =>
  authentication === undefined
    ? Effect.void
    : peer
        .request("authenticate", {
          methodId: authentication.methodId,
          ...(authentication.meta === undefined
            ? {}
            : { ["_meta"]: { ...authentication.meta } }),
        })
        .pipe(Effect.asVoid);

/** `initialize`, the entry's `authenticate`, then the session. */
const handshake = Effect.fn("Acp.handshake")(function* (
  peer: AcpPeer,
  input: OpenInput,
) {
  const initialized = yield* initialize(peer, input.entry);
  yield* authenticate(peer, input.entry);
  const opened = yield* openSession(
    peer,
    input,
    initialized.agentCapabilities?.loadSession === true,
  );
  const version = initialized.agentInfo?.version;
  return { opened, ...(version === undefined ? {} : { version }) };
});

/** Fails the conversation when the process exits or the connection closes, unless Maia closes it. */
export const supervise = Effect.fn("Acp.supervise")(function* (
  input: {
    readonly entry: AcpEntry;
    readonly fatal: Fatal;
    readonly state: State;
  },
  spawned: ManagedOrdinaryProcess,
  peer: AcpPeer,
) {
  const { entry, fatal, state } = input;
  const ended = (message: string) =>
    failOnEnd(state, fatal, makeProcessExitError(message));
  yield* spawned.exit.pipe(
    Effect.andThen(ended(`The ${entry.id} executor process exited.`)),
    Effect.catch((error) => failOnEnd(state, fatal, error)),
    Effect.forkScoped,
  );
  yield* peer.closed.pipe(
    Effect.andThen(ended(`The ${entry.id} executor closed its connection.`)),
    Effect.forkScoped,
  );
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      state.closing = true;
    }),
  );
});

/** The handshake, recording whether the CLI answered as signed in. */
export const openWithSignIn = (peer: AcpPeer, input: OpenInput, fatal: Fatal) =>
  untilFatal(fatal, handshake(peer, input)).pipe(
    Effect.tapError((error) =>
      error.code === "authentication_failed"
        ? input.signedIn(false)
        : Effect.void,
    ),
    Effect.mapError(signInError(input.entry)),
    Effect.tap(() => input.signedIn(true)),
  );

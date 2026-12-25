import type {
  ConnectionLoginStartResult,
  ConnectionUsage,
} from "@maiaos/protocol";
import {
  DateTime,
  Deferred,
  Duration,
  Effect,
  Exit,
  Schema,
  Scope,
} from "effect";

import {
  type CodexSessionChannel,
  codexTurnBudget,
} from "../../../harness/codex/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

type ConnectionLogin = ConnectionLoginStartResult["login"];

const loginStartSchema = Schema.Union([
  Schema.Struct({
    authUrl: Schema.String,
    loginId: Schema.String,
    type: Schema.Literal("chatgpt"),
  }),
  Schema.Struct({
    loginId: Schema.String,
    type: Schema.Literal("chatgptDeviceCode"),
    userCode: Schema.String,
    verificationUrl: Schema.String,
  }),
]);
const decodeLoginStart = Schema.decodeUnknownOption(loginStartSchema, {
  onExcessProperty: "ignore",
});
const loginCompletedSchema = Schema.Struct({
  loginId: Schema.optional(Schema.NullOr(Schema.String)),
  success: Schema.Boolean,
});
const decodeLoginCompleted = Schema.decodeUnknownOption(loginCompletedSchema, {
  onExcessProperty: "ignore",
});

/** Maps the app-server's sign-in start to what the operator must open or type. */
export const codexLoginFromResponse = (
  response: unknown,
  expiresAt: string,
): Effect.Effect<ConnectionLogin, NodeRuntimeError> => {
  const parsed = decodeLoginStart(response);
  if (parsed._tag === "None")
    return Effect.fail(
      makeNodeRuntimeError(
        "frame_invalid",
        "Codex returned an invalid sign-in start.",
      ),
    );
  const value = parsed.value;
  return Effect.succeed(
    value.type === "chatgpt"
      ? { authUrl: value.authUrl, expiresAt, loginId: value.loginId }
      : {
          expiresAt,
          loginId: value.loginId,
          userCode: value.userCode,
          verificationUrl: value.verificationUrl,
        },
  );
};

/** Resolves with the outcome the app-server reports for this sign-in. */
const awaitLoginCompleted = (channel: CodexSessionChannel, loginId: string) =>
  Effect.gen(function* () {
    const done = yield* Deferred.make<boolean, NodeRuntimeError>();
    const route = channel.route({
      budget: codexTurnBudget,
      onFailure: (failure) => {
        Deferred.doneUnsafe(done, failure);
      },
      onRecord: (record) => {
        if (
          record.kind !== "notification" ||
          record.method !== "account/login/completed"
        )
          return;
        const completed = decodeLoginCompleted(record.params);
        if (completed._tag === "None") return;
        if ((completed.value.loginId ?? loginId) !== loginId) return;
        Deferred.doneUnsafe(done, Effect.succeed(completed.value.success));
      },
    });
    return yield* Deferred.await(done).pipe(
      Effect.ensuring(Effect.sync(route.release)),
    );
  });

export type CodexLoginInput = {
  readonly channel: CodexSessionChannel;
  readonly connectionId: string;
  readonly expiresAt: string;
  readonly flow: "browser" | "device-code";
  readonly minutes: number;
  readonly readUsage: (
    channel: CodexSessionChannel,
    checkedAt: string,
  ) => Effect.Effect<ConnectionUsage, NodeRuntimeError>;
  readonly recordUsage: (
    connectionId: string,
    usage: ConnectionUsage,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Closed once the sign-in settles, which ends the app-server. */
  readonly scope: Scope.Closeable;
};

/** After a successful sign-in, the same process reads the account's first usage. */
const recordFirstUsage = (input: CodexLoginInput) =>
  DateTime.now.pipe(
    Effect.map(DateTime.formatIso),
    Effect.flatMap((checkedAt) => input.readUsage(input.channel, checkedAt)),
    Effect.flatMap((usage) => input.recordUsage(input.connectionId, usage)),
  );

const waitThenClose = (input: CodexLoginInput, loginId: string) =>
  awaitLoginCompleted(input.channel, loginId).pipe(
    Effect.timeoutOrElse({
      duration: Duration.minutes(input.minutes),
      orElse: () => Effect.succeed(false),
    }),
    Effect.flatMap((success) =>
      success ? recordFirstUsage(input) : Effect.void,
    ),
    Effect.ignore,
    Effect.ensuring(Scope.close(input.scope, Exit.void)),
  );

/** Starts the sign-in, then waits for it in the background inside the login scope. */
export const superviseCodexLogin = Effect.fn("ConnectionUsage.superviseLogin")(
  function* (input: CodexLoginInput) {
    const response = yield* input.channel.request({
      method: "account/login/start",
      params: {
        type: input.flow === "browser" ? "chatgpt" : "chatgptDeviceCode",
      },
    });
    const login = yield* codexLoginFromResponse(response, input.expiresAt);
    yield* Effect.forkIn(waitThenClose(input, login.loginId), input.scope);
    return login;
  },
);

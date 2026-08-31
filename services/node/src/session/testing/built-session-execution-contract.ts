import { Context, type Effect, type Layer } from "effect";

import type { BuiltSessionAuthorityFailure } from "./built-session-execution-failure.js";
import type { BuiltSessionOwnerKind } from "./built-session-execution-policy.js";
import type { FakeProviderGateName } from "./built-session-execution-provider.js";
import type { BuiltSessionSessionEmptyReceipt } from "./built-session-execution-receipt.js";
import type {
  BuiltSessionInvocationSnapshot,
  BuiltSessionNumericResult,
  BuiltSessionOwnedRootSnapshot,
  BuiltSessionReleaseRegistrySnapshot,
  BuiltSessionSessionSnapshot,
  OfficialFakeSnapshot,
} from "./built-session-execution-snapshot.js";

export type BuiltSessionInvocationRequest = {
  readonly abortSignal?: AbortSignal;
  readonly allowTestProvider?: boolean;
  readonly cleanupReserveMilliseconds: number;
  readonly cliArguments: readonly string[];
  readonly environment: Record<string, string | undefined>;
  readonly maximumTotalMilliseconds: number;
  readonly maxOutputBytes: number;
  readonly ownerKind: BuiltSessionOwnerKind;
  readonly program: string;
  readonly rootPath?: string;
  readonly sessionAuthorityId?: string;
  readonly stdin?: string;
};

export type BuiltSessionExecutionAuthorityService = {
  readonly createOwnedRoot: (input: {
    readonly createdAt: number;
    readonly deadline: number;
    readonly parentDirectory: string;
    readonly sessionAuthorityId: string;
  }) => Effect.Effect<
    BuiltSessionOwnedRootSnapshot,
    BuiltSessionAuthorityFailure
  >;
  readonly createSession: (input: {
    readonly rootPath?: string;
  }) => Effect.Effect<
    { readonly sessionAuthorityId: string },
    BuiltSessionAuthorityFailure
  >;
  readonly inspectInvocation: (
    invocationId: string,
  ) => Effect.Effect<
    BuiltSessionInvocationSnapshot,
    BuiltSessionAuthorityFailure
  >;
  readonly inspectReleaseRegistry: () => Effect.Effect<BuiltSessionReleaseRegistrySnapshot>;
  readonly inspectRootEligibility: (
    rootPath: string,
  ) => Effect.Effect<boolean, BuiltSessionAuthorityFailure>;
  readonly inspectSession: (
    sessionAuthorityId: string,
  ) => Effect.Effect<BuiltSessionSessionSnapshot, BuiltSessionAuthorityFailure>;
  readonly inspectSessionInvocations: (
    sessionAuthorityId: string,
  ) => Effect.Effect<readonly string[], BuiltSessionAuthorityFailure>;
  readonly proveSessionEmpty: (input: {
    readonly cleanupReserveMilliseconds: number;
    readonly maximumTotalMilliseconds: number;
    readonly sessionAuthorityId: string;
  }) => Effect.Effect<
    BuiltSessionSessionEmptyReceipt,
    BuiltSessionAuthorityFailure
  >;
  readonly release: (invocationId: string) => Effect.Effect<void>;
  readonly removeOwnedRoot: (input: {
    readonly rootPath: string;
  }) => Effect.Effect<never, BuiltSessionAuthorityFailure>;
  readonly runInvocation: (
    request: BuiltSessionInvocationRequest,
  ) => Effect.Effect<BuiltSessionNumericResult, BuiltSessionAuthorityFailure>;
};

export class BuiltSessionExecutionAuthority extends Context.Service<
  BuiltSessionExecutionAuthority,
  BuiltSessionExecutionAuthorityService
>()("@maiaos/node/session/testing/BuiltSessionExecutionAuthority") {}

export type OfficialFakeEventName =
  | "acquireEntered"
  | "emptyEntered"
  | "prepared"
  | "prepareEntered"
  | "semanticExitCompleted"
  | "startDispatched"
  | "startedAndWaitingForExit"
  | "terminateEntered";

export type OfficialFakeGateName = FakeProviderGateName;

export type OfficialFakeControl = {
  readonly awaitEvent: (
    name: OfficialFakeEventName,
  ) => Effect.Effect<true, BuiltSessionAuthorityFailure>;
  readonly inspect: () => Effect.Effect<OfficialFakeSnapshot>;
  readonly releaseGate: (
    name: OfficialFakeGateName,
  ) => Effect.Effect<void, BuiltSessionAuthorityFailure>;
};

export type BuiltSessionTestHarness = {
  readonly control: OfficialFakeControl;
  readonly layer: Layer.Layer<BuiltSessionExecutionAuthority>;
};

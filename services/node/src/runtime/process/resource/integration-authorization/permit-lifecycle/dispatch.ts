import type { AuthorizationDatabase } from "../records/index.js";
import {
  CODEX_INTEGRATION,
  type CommandInput,
  type IntegrationPolicyRevisionSnapshot,
  parseAuthorizationRevision,
  parseNodeClockRecordedAtMs,
  type PermitProjection,
  type PermitRow,
  projectPermit,
  type ReplayResult,
  requireMonotonicTimestamp,
  withReplay,
} from "../records/index.js";

import {
  type CodexScoped,
  type IntegrationScope,
  readPermitOrCorrupt,
  requirePermitForTransition,
  requirePermitState,
  requirePolicyInput,
  resolveTransitionGuardDenial,
  terminalizePermit,
  type TransitionGuardInput,
} from "./transition.js";

const UPDATE_DISPATCHING_SQL = `UPDATE integration_authorization_permits
  SET state = 'dispatching',
      dispatching_at = ?,
      dispatching_at_ms = ?
  WHERE permit_id = ?`;

type PermitDispatchInput = CommandInput &
  IntegrationScope & {
    readonly permitId: string;
    readonly policy: IntegrationPolicyRevisionSnapshot;
    readonly revision: string;
  };

type PermitDispatchResult = {
  readonly method: "integration.permit.dispatch";
  readonly permit: PermitProjection;
};

const maybeTerminalizeBeforeDispatch = (
  database: AuthorizationDatabase,
  input: TransitionGuardInput,
): PermitProjection | undefined => {
  const denial = resolveTransitionGuardDenial(database, input);
  if (denial === undefined) {
    return undefined;
  }
  return projectPermit(
    terminalizePermit(database, { ...input, reason: denial }),
  );
};

const parseDispatchInput = (input: PermitDispatchInput) => ({
  expectedRevision: parseAuthorizationRevision(input.revision),
  policy: requirePolicyInput(input.policy, input.integration),
  recordedAtMs: parseNodeClockRecordedAtMs(
    input.recordedAt,
    "The permit dispatch timestamp",
  ),
});

const persistDispatchingPermit = (
  database: AuthorizationDatabase,
  input: {
    readonly permitId: string;
    readonly recordedAt: string;
    readonly recordedAtMs: number;
  },
): PermitProjection => {
  database
    .prepare(UPDATE_DISPATCHING_SQL)
    .run(input.recordedAt, input.recordedAtMs, input.permitId);
  return projectPermit(readPermitOrCorrupt(database, input.permitId));
};

const parseDispatchContext = (
  database: AuthorizationDatabase,
  input: PermitDispatchInput,
): {
  readonly parsed: ReturnType<typeof parseDispatchInput>;
  readonly permit: PermitRow;
} => {
  const parsed = parseDispatchInput(input);
  const permit = requirePermitForTransition(database, input);
  requirePermitState(
    permit,
    "issued",
    "The integration permit is not in issued state.",
  );
  requireMonotonicTimestamp(
    parsed.recordedAtMs,
    permit.issuedAtMs,
    "The permit dispatch timestamp",
  );
  return { parsed, permit };
};

const runDispatchIntegrationPermit = (
  database: AuthorizationDatabase,
  input: PermitDispatchInput,
): PermitDispatchResult => {
  const context = parseDispatchContext(database, input);
  const terminal = maybeTerminalizeBeforeDispatch(database, {
    expectedRevision: context.parsed.expectedRevision,
    integration: input.integration,
    permit: context.permit,
    policy: context.parsed.policy,
    recordedAt: input.recordedAt,
    recordedAtMs: context.parsed.recordedAtMs,
  });
  if (terminal !== undefined) {
    return { method: "integration.permit.dispatch", permit: terminal };
  }
  return {
    method: "integration.permit.dispatch",
    permit: persistDispatchingPermit(database, {
      permitId: context.permit.permitId,
      recordedAt: input.recordedAt,
      recordedAtMs: context.parsed.recordedAtMs,
    }),
  };
};

export const dispatchIntegrationPermit = (
  database: AuthorizationDatabase,
  input: PermitDispatchInput,
): ReplayResult<PermitDispatchResult> =>
  withReplay(
    database,
    { ...input, method: "integration.permit.dispatch" },
    () => runDispatchIntegrationPermit(database, input),
  );

export const dispatchCodexIntegrationPermit = (
  database: AuthorizationDatabase,
  input: CodexScoped<PermitDispatchInput>,
): ReplayResult<{
  readonly method: "integration.permit.dispatch";
  readonly permit: PermitProjection;
}> =>
  dispatchIntegrationPermit(database, {
    ...input,
    integration: CODEX_INTEGRATION,
  });

import type { CommandReceipt } from "../command-receipt/index.js";
import { worktreeBranchNameEffectSchema } from "../execution/worktree/effect-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import {
  type InferRuntimeSchema,
  namedRuntimeSchema,
} from "../runtime-schema/index.js";

import type {
  SessionBackgroundCancelConfirmResult,
  SessionBackgroundCancelPreviewResult,
  SessionBackgroundListResult,
  SessionBackgroundMarkResult,
} from "./background/index.js";
import type {
  SessionCheckpointListResult,
  SessionCheckpointRewindConfirmResult,
  SessionCheckpointRewindPreviewResult,
} from "./checkpoint/index.js";
import type { SessionDefaultsShowResult } from "./defaults/index.js";
import {
  sessionArchiveResultEffectSchema,
  sessionCreateParametersEffectSchema,
  sessionCreateResultEffectSchema,
  sessionDeliveryEffectSchema,
  sessionEffectSchema,
  sessionEventEffectSchema,
  sessionEventsListParametersEffectSchema,
  sessionEventsListResultEffectSchema,
  sessionExecutorKindEffectSchema,
  sessionForkConfirmParametersEffectSchema,
  sessionForkConfirmResultEffectSchema,
  sessionForkPreviewParametersEffectSchema,
  sessionForkPreviewResultEffectSchema,
  sessionInboxAckParametersEffectSchema,
  sessionInboxAckResultEffectSchema,
  sessionInboxCheckParametersEffectSchema,
  sessionInboxCheckResultEffectSchema,
  sessionListParametersEffectSchema,
  sessionListResultEffectSchema,
  sessionMailboxEffectSchema,
  sessionMessageEffectSchema,
  sessionMessageSendParametersEffectSchema,
  sessionMessageSendResultEffectSchema,
  sessionPinParametersEffectSchema,
  sessionPinResultEffectSchema,
  sessionRenameParametersEffectSchema,
  sessionRenameResultEffectSchema,
  sessionSettingsSetParametersEffectSchema,
  sessionSettingsSetResultEffectSchema,
  sessionSetupConfirmParametersEffectSchema,
  sessionSetupConfirmResultEffectSchema,
  sessionSetupPreviewParametersEffectSchema,
  sessionSetupPreviewResultEffectSchema,
  sessionShowParametersEffectSchema,
  sessionShowResultEffectSchema,
  sessionSpawnConfirmParametersEffectSchema,
  sessionSpawnConfirmResultEffectSchema,
  sessionSpawnPreviewParametersEffectSchema,
  sessionSpawnPreviewResultEffectSchema,
  sessionStartParametersEffectSchema,
  sessionStartResultEffectSchema,
  sessionSwitchConfirmParametersEffectSchema,
  sessionSwitchConfirmResultEffectSchema,
  sessionSwitchPreviewParametersEffectSchema,
  sessionSwitchPreviewResultEffectSchema,
  sessionToolsSetConfirmResultEffectSchema,
  sessionWaitParametersEffectSchema,
  sessionWaitResultEffectSchema,
} from "./effect-schema.js";
import {
  sessionSpawnCapsConfirmParametersEffectSchema,
  sessionSpawnCapsConfirmResultEffectSchema,
  sessionSpawnCapsPreviewParametersEffectSchema,
  sessionSpawnCapsPreviewResultEffectSchema,
  sessionSpawnCapsRecordEffectSchema,
  sessionSpawnCapsShowParametersEffectSchema,
  sessionSpawnCapsShowResultEffectSchema,
} from "./effect-schema.js";
import {
  sessionContextBreakdownEffectSchema,
  sessionToolsSetConfirmParametersEffectSchema,
  sessionToolsSetPreviewParametersEffectSchema,
  sessionToolsSetPreviewResultEffectSchema,
} from "./fields/effect-schema.js";
import type { SessionObserveResult } from "./observation-contract.js";
import type { SessionPlacementShowResult } from "./placement/index.js";
import type { SessionSearchResult } from "./search/index.js";
import type {
  SessionRemoteChild,
  SessionResumeResult,
  SessionStopResult,
} from "./stop-resume-contract.js";
import type {
  SessionReadMarkResult,
  SessionSnoozeClearResult,
  SessionSnoozeSetResult,
} from "./triage/index.js";
import {
  sessionUsageLimitEffectSchema,
  sessionUsageLimitSetParametersEffectSchema,
  sessionUsageLimitSetResultEffectSchema,
} from "./turn-event-effect-schema.js";
import type { SessionUnarchiveResult } from "./unarchive/index.js";
import {
  sessionArchiveParametersEffectSchema,
  sessionBaseRefEffectSchema,
  sessionDiffParametersEffectSchema,
  sessionDiffResultEffectSchema,
  sessionGitStatusParametersEffectSchema,
  sessionGitStatusResultEffectSchema,
  sessionWorktreeEffectSchema,
} from "./worktree-effect-schema.js";

export const sessionSchema = makeEffectRuntimeSchema(sessionEffectSchema);
export type Session = InferRuntimeSchema<typeof sessionSchema>;

/**
 * Why a Session or a turn failed: a protocol error code and a short message
 * Maia wrote, never vendor output.
 */
export type FailureDetail = NonNullable<Session["failure"]>;

export const sessionEventSchema = makeEffectRuntimeSchema(
  sessionEventEffectSchema,
);
export type SessionEvent = InferRuntimeSchema<typeof sessionEventSchema>;

export const sessionCreateParametersSchema = makeEffectRuntimeSchema(
  sessionCreateParametersEffectSchema,
);
export type SessionCreateParameters = InferRuntimeSchema<
  typeof sessionCreateParametersSchema
>;

/** An executor id: lowercase kebab text; the Node's registry decides which ids exist. */
export const sessionExecutorKindSchema = makeEffectRuntimeSchema(
  sessionExecutorKindEffectSchema,
);

export const sessionMailboxSchema = makeEffectRuntimeSchema(
  sessionMailboxEffectSchema,
);
export type SessionMailbox = InferRuntimeSchema<typeof sessionMailboxSchema>;

export const sessionMessageSchema = makeEffectRuntimeSchema(
  sessionMessageEffectSchema,
);
export type SessionMessage = InferRuntimeSchema<typeof sessionMessageSchema>;

export const sessionDeliverySchema = makeEffectRuntimeSchema(
  sessionDeliveryEffectSchema,
);
export type SessionDelivery = InferRuntimeSchema<typeof sessionDeliverySchema>;

export const sessionMessageSendParametersSchema = makeEffectRuntimeSchema(
  sessionMessageSendParametersEffectSchema,
);
export type SessionMessageSendParameters = InferRuntimeSchema<
  typeof sessionMessageSendParametersSchema
>;

export const sessionInboxCheckParametersSchema = makeEffectRuntimeSchema(
  sessionInboxCheckParametersEffectSchema,
);
export type SessionInboxCheckParameters = InferRuntimeSchema<
  typeof sessionInboxCheckParametersSchema
>;

export const sessionInboxAckParametersSchema = makeEffectRuntimeSchema(
  sessionInboxAckParametersEffectSchema,
);
export type SessionInboxAckParameters = InferRuntimeSchema<
  typeof sessionInboxAckParametersSchema
>;

export const sessionListParametersSchema = makeEffectRuntimeSchema(
  sessionListParametersEffectSchema,
);
export type SessionListParameters = InferRuntimeSchema<
  typeof sessionListParametersSchema
>;

export const sessionShowParametersSchema = makeEffectRuntimeSchema(
  sessionShowParametersEffectSchema,
);
export type SessionShowParameters = InferRuntimeSchema<
  typeof sessionShowParametersSchema
>;

export const sessionWaitParametersSchema = makeEffectRuntimeSchema(
  sessionWaitParametersEffectSchema,
);
export type SessionWaitParameters = InferRuntimeSchema<
  typeof sessionWaitParametersSchema
>;

// Named composition keeps dist/session/contract.d.ts Effect-free under the
// declaration-graph budget; contract.test.ts proves strict Equal<...> with the Effect schema.
export type SessionWaitResult = {
  readonly method: "session.wait";
  readonly satisfied: boolean;
  readonly session: Session;
};
export const sessionWaitResultSchema = namedRuntimeSchema<SessionWaitResult>()(
  makeEffectRuntimeSchema(sessionWaitResultEffectSchema),
);

export const sessionEventsListParametersSchema = makeEffectRuntimeSchema(
  sessionEventsListParametersEffectSchema,
);
export type SessionEventsListParameters = InferRuntimeSchema<
  typeof sessionEventsListParametersSchema
>;

export const sessionCreateResultSchema = makeEffectRuntimeSchema(
  sessionCreateResultEffectSchema,
);
export type SessionCreateResult = InferRuntimeSchema<
  typeof sessionCreateResultSchema
>;

export const sessionMessageSendResultSchema = makeEffectRuntimeSchema(
  sessionMessageSendResultEffectSchema,
);
export type SessionMessageSendResult = InferRuntimeSchema<
  typeof sessionMessageSendResultSchema
>;

export const sessionInboxCheckResultSchema = makeEffectRuntimeSchema(
  sessionInboxCheckResultEffectSchema,
);
export type SessionInboxCheckResult = InferRuntimeSchema<
  typeof sessionInboxCheckResultSchema
>;

export const sessionInboxAckResultSchema = makeEffectRuntimeSchema(
  sessionInboxAckResultEffectSchema,
);
export type SessionInboxAckResult = InferRuntimeSchema<
  typeof sessionInboxAckResultSchema
>;

export const sessionListResultSchema = makeEffectRuntimeSchema(
  sessionListResultEffectSchema,
);
export type SessionListResult = InferRuntimeSchema<
  typeof sessionListResultSchema
>;

export type SessionContextBreakdown = {
  readonly basis: "estimated" | "reported";
  readonly compacted?: true;
  readonly overestimated?: true;
  readonly segments: readonly {
    readonly basis: "estimated" | "measured";
    readonly kind: "messages" | "other" | "system" | "tool_outputs" | "tools";
    readonly percent: number;
    readonly tokens: number;
  }[];
  readonly totalTokens: number;
  readonly windowTokens?: number;
};
export const sessionContextBreakdownSchema =
  namedRuntimeSchema<SessionContextBreakdown>()(
    makeEffectRuntimeSchema(sessionContextBreakdownEffectSchema),
  );
export type SessionShowResult = {
  readonly contextBreakdown?: SessionContextBreakdown;
  readonly method: "session.show";
  readonly remoteChildren?: readonly SessionRemoteChild[];
  readonly session: Omit<Session, "worktree"> & {
    readonly worktree?: SessionWorktree & { readonly path?: string };
  };
};
export const sessionShowResultSchema = namedRuntimeSchema<SessionShowResult>()(
  makeEffectRuntimeSchema(sessionShowResultEffectSchema),
);

export const sessionEventsListResultSchema = makeEffectRuntimeSchema(
  sessionEventsListResultEffectSchema,
);
export type SessionEventsListResult = InferRuntimeSchema<
  typeof sessionEventsListResultSchema
>;

export const sessionStartParametersSchema = makeEffectRuntimeSchema(
  sessionStartParametersEffectSchema,
);
export type SessionStartParameters = InferRuntimeSchema<
  typeof sessionStartParametersSchema
>;

// Named composition keeps dist/session/contract.d.ts Effect-free under the
// declaration-graph budget; contract.test.ts proves strict Equal<...> with the Effect schema.
export type SessionStartResult = {
  readonly delivery: "duplicate" | "new";
  readonly method: "session.start";
  readonly receipt: CommandReceipt;
  readonly session: Session;
};
export const sessionStartResultSchema =
  namedRuntimeSchema<SessionStartResult>()(
    makeEffectRuntimeSchema(sessionStartResultEffectSchema),
  );

export type SessionResult =
  | SessionArchiveResult
  | SessionBackgroundCancelConfirmResult
  | SessionBackgroundCancelPreviewResult
  | SessionBackgroundListResult
  | SessionBackgroundMarkResult
  | SessionCheckpointListResult
  | SessionCheckpointRewindConfirmResult
  | SessionCheckpointRewindPreviewResult
  | SessionCreateResult
  | SessionDefaultsShowResult
  | SessionDiffResult
  | SessionEventsListResult
  | SessionForkConfirmResult
  | SessionForkPreviewResult
  | SessionGitStatusResult
  | SessionInboxAckResult
  | SessionInboxCheckResult
  | SessionListResult
  | SessionMessageSendResult
  | SessionObserveResult
  | SessionPinResult
  | SessionPlacementShowResult
  | SessionReadMarkResult
  | SessionRenameResult
  | SessionResumeResult
  | SessionSearchResult
  | SessionSettingsSetResult
  | SessionSetupConfirmResult
  | SessionSetupPreviewResult
  | SessionShowResult
  | SessionSnoozeClearResult
  | SessionSnoozeSetResult
  | SessionSpawnConfirmResult
  | SessionSpawnPreviewResult
  | SessionStartResult
  | SessionStopResult
  | SessionSwitchConfirmResult
  | SessionSwitchPreviewResult
  | SessionToolsSetConfirmResult
  | SessionToolsSetPreviewResult
  | SessionUnarchiveResult
  | SessionUsageLimitSetResult
  | SessionWaitResult;

export const sessionBaseRefSchema = makeEffectRuntimeSchema(
  sessionBaseRefEffectSchema,
);

export type SessionBaseRef = InferRuntimeSchema<typeof sessionBaseRefSchema>;

/** The branch a coding Session may name for its new worktree. */
export const sessionBranchNameSchema = makeEffectRuntimeSchema(
  worktreeBranchNameEffectSchema,
);

export const sessionWorktreeSchema = makeEffectRuntimeSchema(
  sessionWorktreeEffectSchema,
);

export type SessionWorktree = InferRuntimeSchema<typeof sessionWorktreeSchema>;

export const sessionDiffParametersSchema = makeEffectRuntimeSchema(
  sessionDiffParametersEffectSchema,
);

export type SessionDiffParameters = InferRuntimeSchema<
  typeof sessionDiffParametersSchema
>;

export const sessionDiffResultSchema = makeEffectRuntimeSchema(
  sessionDiffResultEffectSchema,
);

export type SessionDiffResult = InferRuntimeSchema<
  typeof sessionDiffResultSchema
>;

export const sessionGitStatusParametersSchema = makeEffectRuntimeSchema(
  sessionGitStatusParametersEffectSchema,
);

export type SessionGitStatusParameters = InferRuntimeSchema<
  typeof sessionGitStatusParametersSchema
>;

export const sessionGitStatusResultSchema = makeEffectRuntimeSchema(
  sessionGitStatusResultEffectSchema,
);

export type SessionGitStatusResult = InferRuntimeSchema<
  typeof sessionGitStatusResultSchema
>;

export const sessionArchiveParametersSchema = makeEffectRuntimeSchema(
  sessionArchiveParametersEffectSchema,
);

export type SessionArchiveParameters = InferRuntimeSchema<
  typeof sessionArchiveParametersSchema
>;

export const sessionArchiveResultSchema = makeEffectRuntimeSchema(
  sessionArchiveResultEffectSchema,
);

export type SessionArchiveResult = InferRuntimeSchema<
  typeof sessionArchiveResultSchema
>;

export const sessionForkPreviewParametersSchema = makeEffectRuntimeSchema(
  sessionForkPreviewParametersEffectSchema,
);
export type SessionForkPreviewParameters = InferRuntimeSchema<
  typeof sessionForkPreviewParametersSchema
>;
export const sessionForkPreviewResultSchema = makeEffectRuntimeSchema(
  sessionForkPreviewResultEffectSchema,
);
export type SessionForkPreviewResult = InferRuntimeSchema<
  typeof sessionForkPreviewResultSchema
>;
export const sessionForkConfirmParametersSchema = makeEffectRuntimeSchema(
  sessionForkConfirmParametersEffectSchema,
);
export type SessionForkConfirmParameters = InferRuntimeSchema<
  typeof sessionForkConfirmParametersSchema
>;
export const sessionForkConfirmResultSchema = makeEffectRuntimeSchema(
  sessionForkConfirmResultEffectSchema,
);
export type SessionForkConfirmResult = InferRuntimeSchema<
  typeof sessionForkConfirmResultSchema
>;

export const sessionSetupPreviewParametersSchema = makeEffectRuntimeSchema(
  sessionSetupPreviewParametersEffectSchema,
);
export type SessionSetupPreviewParameters = InferRuntimeSchema<
  typeof sessionSetupPreviewParametersSchema
>;
export const sessionSetupPreviewResultSchema = makeEffectRuntimeSchema(
  sessionSetupPreviewResultEffectSchema,
);
export type SessionSetupPreviewResult = InferRuntimeSchema<
  typeof sessionSetupPreviewResultSchema
>;
export const sessionSetupConfirmParametersSchema = makeEffectRuntimeSchema(
  sessionSetupConfirmParametersEffectSchema,
);
export type SessionSetupConfirmParameters = InferRuntimeSchema<
  typeof sessionSetupConfirmParametersSchema
>;
export const sessionSetupConfirmResultSchema = makeEffectRuntimeSchema(
  sessionSetupConfirmResultEffectSchema,
);
export type SessionSetupConfirmResult = InferRuntimeSchema<
  typeof sessionSetupConfirmResultSchema
>;

export const sessionSpawnPreviewParametersSchema = makeEffectRuntimeSchema(
  sessionSpawnPreviewParametersEffectSchema,
);

export type SessionSpawnPreviewParameters = InferRuntimeSchema<
  typeof sessionSpawnPreviewParametersSchema
>;

export const sessionSpawnPreviewResultSchema = makeEffectRuntimeSchema(
  sessionSpawnPreviewResultEffectSchema,
);

export type SessionSpawnPreviewResult = InferRuntimeSchema<
  typeof sessionSpawnPreviewResultSchema
>;

export const sessionSpawnConfirmParametersSchema = makeEffectRuntimeSchema(
  sessionSpawnConfirmParametersEffectSchema,
);

export type SessionSpawnConfirmParameters = InferRuntimeSchema<
  typeof sessionSpawnConfirmParametersSchema
>;

export const sessionSpawnConfirmResultSchema = makeEffectRuntimeSchema(
  sessionSpawnConfirmResultEffectSchema,
);

export type SessionSpawnConfirmResult = InferRuntimeSchema<
  typeof sessionSpawnConfirmResultSchema
>;

export const sessionSwitchPreviewParametersSchema = makeEffectRuntimeSchema(
  sessionSwitchPreviewParametersEffectSchema,
);
export type SessionSwitchPreviewParameters = InferRuntimeSchema<
  typeof sessionSwitchPreviewParametersSchema
>;
export const sessionSwitchPreviewResultSchema = makeEffectRuntimeSchema(
  sessionSwitchPreviewResultEffectSchema,
);
export type SessionSwitchPreviewResult = InferRuntimeSchema<
  typeof sessionSwitchPreviewResultSchema
>;
export const sessionSwitchConfirmParametersSchema = makeEffectRuntimeSchema(
  sessionSwitchConfirmParametersEffectSchema,
);
export type SessionSwitchConfirmParameters = InferRuntimeSchema<
  typeof sessionSwitchConfirmParametersSchema
>;
export const sessionSwitchConfirmResultSchema = makeEffectRuntimeSchema(
  sessionSwitchConfirmResultEffectSchema,
);
export type SessionSwitchConfirmResult = InferRuntimeSchema<
  typeof sessionSwitchConfirmResultSchema
>;

export const sessionPinParametersSchema = makeEffectRuntimeSchema(
  sessionPinParametersEffectSchema,
);

export type SessionPinParameters = InferRuntimeSchema<
  typeof sessionPinParametersSchema
>;

export const sessionPinResultSchema = makeEffectRuntimeSchema(
  sessionPinResultEffectSchema,
);

export type SessionPinResult = InferRuntimeSchema<
  typeof sessionPinResultSchema
>;

export const sessionUsageLimitSchema = makeEffectRuntimeSchema(
  sessionUsageLimitEffectSchema,
);
export type SessionUsageLimit = InferRuntimeSchema<
  typeof sessionUsageLimitSchema
>;

export const sessionUsageLimitSetParametersSchema = makeEffectRuntimeSchema(
  sessionUsageLimitSetParametersEffectSchema,
);
export type SessionUsageLimitSetParameters = InferRuntimeSchema<
  typeof sessionUsageLimitSetParametersSchema
>;

export const sessionUsageLimitSetResultSchema = makeEffectRuntimeSchema(
  sessionUsageLimitSetResultEffectSchema,
);
export type SessionUsageLimitSetResult = InferRuntimeSchema<
  typeof sessionUsageLimitSetResultSchema
>;

export const sessionRenameParametersSchema = makeEffectRuntimeSchema(
  sessionRenameParametersEffectSchema,
);

export type SessionRenameParameters = InferRuntimeSchema<
  typeof sessionRenameParametersSchema
>;

export const sessionRenameResultSchema = makeEffectRuntimeSchema(
  sessionRenameResultEffectSchema,
);

export type SessionRenameResult = InferRuntimeSchema<
  typeof sessionRenameResultSchema
>;

export const sessionSettingsSetParametersSchema = makeEffectRuntimeSchema(
  sessionSettingsSetParametersEffectSchema,
);

export type SessionSettingsSetParameters = InferRuntimeSchema<
  typeof sessionSettingsSetParametersSchema
>;

export const sessionSettingsSetResultSchema = makeEffectRuntimeSchema(
  sessionSettingsSetResultEffectSchema,
);

export type SessionSettingsSetResult = InferRuntimeSchema<
  typeof sessionSettingsSetResultSchema
>;

export type SessionToolsSetConfirmParameters =
  SessionToolsSetPreviewParameters & {
    readonly expectedRevision: string;
    readonly inputDigest: string;
    readonly proof: string;
    readonly validUntil: string;
  };
export const sessionToolsSetConfirmParametersSchema =
  namedRuntimeSchema<SessionToolsSetConfirmParameters>()(
    makeEffectRuntimeSchema(sessionToolsSetConfirmParametersEffectSchema),
  );

export type SessionToolsSetConfirmResult = {
  readonly delivery: "duplicate" | "new";
  readonly method: "session.tools.set.confirm";
  readonly receipt: CommandReceipt;
  readonly session: Session;
};
export const sessionToolsSetConfirmResultSchema =
  namedRuntimeSchema<SessionToolsSetConfirmResult>()(
    makeEffectRuntimeSchema(sessionToolsSetConfirmResultEffectSchema),
  );

export type SessionToolsSetPreviewParameters = {
  readonly change: {
    readonly mcpServers?: Session["mcpServers"];
    readonly tools?: null | Session["tools"];
  };
  readonly commandId: string;
  readonly sessionId: string;
};
export const sessionToolsSetPreviewParametersSchema =
  namedRuntimeSchema<SessionToolsSetPreviewParameters>()(
    makeEffectRuntimeSchema(sessionToolsSetPreviewParametersEffectSchema),
  );

export type SessionToolsSetPreviewResult = SessionToolsSetConfirmParameters & {
  readonly current: Pick<Session, "mcpServers" | "tools">;
  readonly method: "session.tools.set.preview";
};
export const sessionToolsSetPreviewResultSchema =
  namedRuntimeSchema<SessionToolsSetPreviewResult>()(
    makeEffectRuntimeSchema(sessionToolsSetPreviewResultEffectSchema),
  );

export const sessionSpawnCapsRecordSchema = makeEffectRuntimeSchema(
  sessionSpawnCapsRecordEffectSchema,
);
export const sessionSpawnCapsShowParametersSchema = makeEffectRuntimeSchema(
  sessionSpawnCapsShowParametersEffectSchema,
);
export const sessionSpawnCapsShowResultSchema = makeEffectRuntimeSchema(
  sessionSpawnCapsShowResultEffectSchema,
);
export const sessionSpawnCapsPreviewParametersSchema = makeEffectRuntimeSchema(
  sessionSpawnCapsPreviewParametersEffectSchema,
);
export const sessionSpawnCapsPreviewResultSchema = makeEffectRuntimeSchema(
  sessionSpawnCapsPreviewResultEffectSchema,
);
export const sessionSpawnCapsConfirmParametersSchema = makeEffectRuntimeSchema(
  sessionSpawnCapsConfirmParametersEffectSchema,
);
export const sessionSpawnCapsConfirmResultSchema = makeEffectRuntimeSchema(
  sessionSpawnCapsConfirmResultEffectSchema,
);

export type SessionSpawnCapsRecord = InferRuntimeSchema<
  typeof sessionSpawnCapsRecordSchema
>;
export type SessionSpawnCaps = SessionSpawnCapsRecord["caps"];
export type SessionSpawnCapsShowParameters = InferRuntimeSchema<
  typeof sessionSpawnCapsShowParametersSchema
>;
export type SessionSpawnCapsShowResult = InferRuntimeSchema<
  typeof sessionSpawnCapsShowResultSchema
>;
export type SessionSpawnCapsPreviewParameters = InferRuntimeSchema<
  typeof sessionSpawnCapsPreviewParametersSchema
>;
export type SessionSpawnCapsPreviewResult = InferRuntimeSchema<
  typeof sessionSpawnCapsPreviewResultSchema
>;
export type SessionSpawnCapsConfirmParameters = InferRuntimeSchema<
  typeof sessionSpawnCapsConfirmParametersSchema
>;
export type SessionSpawnCapsConfirmResult = InferRuntimeSchema<
  typeof sessionSpawnCapsConfirmResultSchema
>;

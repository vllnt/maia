import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { RuntimeSchema } from "../runtime-schema/index.js";

import * as S from "./live-effect-schema.js";
import type * as W from "./live-types.js";

const exact =
  <TPublic>() =>
  <TInferred extends TPublic>(
    schema: RuntimeSchema<TInferred>,
    ..._reverseProof: [TPublic] extends [TInferred] ? [] : [never]
  ): RuntimeSchema<TPublic> =>
    schema;
const r = makeEffectRuntimeSchema;

export const liveTerminalViewportSchema = exact<W.LiveTerminalViewport>()(
  r(S.liveTerminalViewportEffectSchema),
);
export const liveTerminalExecutionCapabilitySchema =
  exact<W.LiveTerminalExecutionCapability>()(
    r(S.liveTerminalExecutionCapabilityEffectSchema),
  );
export const liveTerminalCleanupSchema = exact<W.LiveTerminalCleanup>()(
  r(S.liveTerminalCleanupEffectSchema),
);
export const liveTerminalSessionSchema = exact<W.LiveTerminalSession>()(
  r(S.liveTerminalSessionEffectSchema),
);
export const liveTerminalOutputChunkSchema = exact<W.LiveTerminalOutputChunk>()(
  r(S.liveTerminalOutputChunkEffectSchema),
);
export const liveTerminalObserverEventSchema =
  exact<W.LiveTerminalObserverEvent>()(
    r(S.liveTerminalObserverEventEffectSchema),
  );
export const liveTerminalObserverSnapshotSchema =
  exact<W.LiveTerminalObserverSnapshot>()(
    r(S.liveTerminalObserverSnapshotEffectSchema),
  );
export const liveTerminalControllerRequestSchema =
  exact<W.LiveTerminalControllerRequest>()(
    r(S.liveTerminalControllerRequestEffectSchema),
  );
export const liveTerminalControllerLeaseSchema =
  exact<W.LiveTerminalControllerLease>()(
    r(S.liveTerminalControllerLeaseEffectSchema),
  );
export const liveTerminalMutationReceiptSchema =
  exact<W.LiveTerminalMutationReceipt>()(
    r(S.liveTerminalMutationReceiptEffectSchema),
  );
export const liveTerminalMutationOutcomeUnknownSchema =
  exact<W.LiveTerminalMutationOutcomeUnknown>()(
    r(S.liveTerminalMutationOutcomeUnknownEffectSchema),
  );
export const liveTerminalCreateParametersSchema =
  exact<W.LiveTerminalCreateParameters>()(
    r(S.liveTerminalCreateParametersEffectSchema),
  );
export const liveTerminalCreateResultSchema =
  exact<W.LiveTerminalCreateResult>()(
    r(S.liveTerminalCreateResultEffectSchema),
  );
export const liveTerminalObserverAttachParametersSchema =
  exact<W.LiveTerminalObserverAttachParameters>()(
    r(S.liveTerminalObserverAttachParametersEffectSchema),
  );
export const liveTerminalObserverAttachResultSchema =
  exact<W.LiveTerminalObserverAttachResult>()(
    r(S.liveTerminalObserverAttachResultEffectSchema),
  );
export const liveTerminalObserverCheckParametersSchema =
  exact<W.LiveTerminalObserverCheckParameters>()(
    r(S.liveTerminalObserverCheckParametersEffectSchema),
  );
export const liveTerminalObserverCheckResultSchema =
  exact<W.LiveTerminalObserverCheckResult>()(
    r(S.liveTerminalObserverCheckResultEffectSchema),
  );
export const liveTerminalObserverDetachParametersSchema =
  exact<W.LiveTerminalObserverDetachParameters>()(
    r(S.liveTerminalObserverDetachParametersEffectSchema),
  );
export const liveTerminalObserverDetachResultSchema =
  exact<W.LiveTerminalObserverDetachResult>()(
    r(S.liveTerminalObserverDetachResultEffectSchema),
  );
export const liveTerminalObserverResyncParametersSchema =
  exact<W.LiveTerminalObserverResyncParameters>()(
    r(S.liveTerminalObserverResyncParametersEffectSchema),
  );
export const liveTerminalObserverResyncResultSchema =
  exact<W.LiveTerminalObserverResyncResult>()(
    r(S.liveTerminalObserverResyncResultEffectSchema),
  );
export const liveTerminalControllerRequestParametersSchema =
  exact<W.LiveTerminalControllerRequestParameters>()(
    r(S.liveTerminalControllerRequestParametersEffectSchema),
  );
export const liveTerminalControllerRequestResultSchema =
  exact<W.LiveTerminalControllerRequestResult>()(
    r(S.liveTerminalControllerRequestResultEffectSchema),
  );
export const liveTerminalControllerRequestShowParametersSchema =
  exact<W.LiveTerminalControllerRequestShowParameters>()(
    r(S.liveTerminalControllerRequestShowParametersEffectSchema),
  );
export const liveTerminalControllerRequestShowResultSchema =
  exact<W.LiveTerminalControllerRequestShowResult>()(
    r(S.liveTerminalControllerRequestShowResultEffectSchema),
  );
export const liveTerminalControllerAcquireParametersSchema =
  exact<W.LiveTerminalControllerAcquireParameters>()(
    r(S.liveTerminalControllerAcquireParametersEffectSchema),
  );
export const liveTerminalControllerAcquireResultSchema =
  exact<W.LiveTerminalControllerAcquireResult>()(
    r(S.liveTerminalControllerAcquireResultEffectSchema),
  );
export const liveTerminalControllerRenewParametersSchema =
  exact<W.LiveTerminalControllerRenewParameters>()(
    r(S.liveTerminalControllerRenewParametersEffectSchema),
  );
export const liveTerminalControllerRenewResultSchema =
  exact<W.LiveTerminalControllerRenewResult>()(
    r(S.liveTerminalControllerRenewResultEffectSchema),
  );
export const liveTerminalControllerReleaseParametersSchema =
  exact<W.LiveTerminalControllerReleaseParameters>()(
    r(S.liveTerminalControllerReleaseParametersEffectSchema),
  );
export const liveTerminalControllerReleaseResultSchema =
  exact<W.LiveTerminalControllerReleaseResult>()(
    r(S.liveTerminalControllerReleaseResultEffectSchema),
  );
export const liveTerminalWriteParametersSchema =
  exact<W.LiveTerminalWriteParameters>()(
    r(S.liveTerminalWriteParametersEffectSchema),
  );
export const liveTerminalWriteResultSchema = exact<W.LiveTerminalWriteResult>()(
  r(S.liveTerminalWriteResultEffectSchema),
);
export const liveTerminalResizeParametersSchema =
  exact<W.LiveTerminalResizeParameters>()(
    r(S.liveTerminalResizeParametersEffectSchema),
  );
export const liveTerminalResizeResultSchema =
  exact<W.LiveTerminalResizeResult>()(
    r(S.liveTerminalResizeResultEffectSchema),
  );
export const liveTerminalSignalParametersSchema =
  exact<W.LiveTerminalSignalParameters>()(
    r(S.liveTerminalSignalParametersEffectSchema),
  );
export const liveTerminalSignalResultSchema =
  exact<W.LiveTerminalSignalResult>()(
    r(S.liveTerminalSignalResultEffectSchema),
  );
export const liveTerminalCloseParametersSchema =
  exact<W.LiveTerminalCloseParameters>()(
    r(S.liveTerminalCloseParametersEffectSchema),
  );
export const liveTerminalCloseResultSchema = exact<W.LiveTerminalCloseResult>()(
  r(S.liveTerminalCloseResultEffectSchema),
);
export const liveTerminalRestartParametersSchema =
  exact<W.LiveTerminalRestartParameters>()(
    r(S.liveTerminalRestartParametersEffectSchema),
  );
export const liveTerminalRestartResultSchema =
  exact<W.LiveTerminalRestartResult>()(
    r(S.liveTerminalRestartResultEffectSchema),
  );
export const liveTerminalDeleteParametersSchema =
  exact<W.LiveTerminalDeleteParameters>()(
    r(S.liveTerminalDeleteParametersEffectSchema),
  );
export const liveTerminalDeleteResultSchema =
  exact<W.LiveTerminalDeleteResult>()(
    r(S.liveTerminalDeleteResultEffectSchema),
  );
export const liveTerminalReconcileParametersSchema =
  exact<W.LiveTerminalReconcileParameters>()(
    r(S.liveTerminalReconcileParametersEffectSchema),
  );
export const liveTerminalReconcileResultSchema =
  exact<W.LiveTerminalReconcileResult>()(
    r(S.liveTerminalReconcileResultEffectSchema),
  );

export * from "./live-policy.js";
export type * from "./live-types.js";
export {
  LIVE_TERMINAL_EVENT_SCHEMA_VERSION,
  LIVE_TERMINAL_MUTATION_SCHEMA_VERSION,
  LIVE_TERMINAL_SCHEMA_VERSION,
} from "./live-version.js";

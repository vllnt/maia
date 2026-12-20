import { makeEffectRuntimeSchema } from "../../runtime-schema/effect-schema.js";
import type { RuntimeSchema } from "../../runtime-schema/index.js";

import type {
  LiveTerminalControllerAcquireParameters,
  LiveTerminalControllerAcquireResult,
  LiveTerminalControllerLease,
  LiveTerminalControllerReleaseParameters,
  LiveTerminalControllerReleaseResult,
  LiveTerminalControllerRenewParameters,
  LiveTerminalControllerRenewResult,
  LiveTerminalControllerRequest,
  LiveTerminalControllerRequestParameters,
  LiveTerminalControllerRequestResult,
  LiveTerminalControllerRequestShowParameters,
  LiveTerminalControllerRequestShowResult,
} from "./controller/index.js";
import * as S from "./effect-schema.js";
import type {
  LiveTerminalCloseParameters,
  LiveTerminalCloseResult,
  LiveTerminalCreateParameters,
  LiveTerminalCreateResult,
  LiveTerminalDeleteParameters,
  LiveTerminalDeleteResult,
  LiveTerminalMutationOutcomeUnknown,
  LiveTerminalMutationReceipt,
  LiveTerminalResizeParameters,
  LiveTerminalResizeResult,
  LiveTerminalRestartParameters,
  LiveTerminalRestartResult,
  LiveTerminalSignalParameters,
  LiveTerminalSignalResult,
  LiveTerminalWriteParameters,
  LiveTerminalWriteResult,
} from "./mutation/index.js";
import type {
  LiveTerminalObserverAttachParameters,
  LiveTerminalObserverAttachResult,
  LiveTerminalObserverCheckParameters,
  LiveTerminalObserverCheckResult,
  LiveTerminalObserverDetachParameters,
  LiveTerminalObserverDetachResult,
  LiveTerminalObserverEvent,
  LiveTerminalObserverResyncParameters,
  LiveTerminalObserverResyncResult,
  LiveTerminalObserverSnapshot,
} from "./observer/index.js";
import type {
  LiveTerminalReconcileParameters,
  LiveTerminalReconcileResult,
} from "./reconcile/index.js";
import type {
  LiveTerminalCleanup,
  LiveTerminalExecutionCapability,
  LiveTerminalOutputChunk,
  LiveTerminalSession,
  LiveTerminalViewport,
} from "./session/index.js";

const exact =
  <TPublic>() =>
  <TInferred extends TPublic>(
    schema: RuntimeSchema<TInferred>,
    ..._reverseProof: [TPublic] extends [TInferred] ? [] : [never]
  ): RuntimeSchema<TPublic> =>
    schema;
const r = makeEffectRuntimeSchema;

export const liveTerminalViewportSchema = exact<LiveTerminalViewport>()(
  r(S.liveTerminalViewportEffectSchema),
);
export const liveTerminalExecutionCapabilitySchema =
  exact<LiveTerminalExecutionCapability>()(
    r(S.liveTerminalExecutionCapabilityEffectSchema),
  );
export const liveTerminalCleanupSchema = exact<LiveTerminalCleanup>()(
  r(S.liveTerminalCleanupEffectSchema),
);
export const liveTerminalSessionSchema = exact<LiveTerminalSession>()(
  r(S.liveTerminalSessionEffectSchema),
);
export const liveTerminalOutputChunkSchema = exact<LiveTerminalOutputChunk>()(
  r(S.liveTerminalOutputChunkEffectSchema),
);
export const liveTerminalObserverEventSchema =
  exact<LiveTerminalObserverEvent>()(
    r(S.liveTerminalObserverEventEffectSchema),
  );
export const liveTerminalObserverSnapshotSchema =
  exact<LiveTerminalObserverSnapshot>()(
    r(S.liveTerminalObserverSnapshotEffectSchema),
  );
export const liveTerminalControllerRequestSchema =
  exact<LiveTerminalControllerRequest>()(
    r(S.liveTerminalControllerRequestEffectSchema),
  );
export const liveTerminalControllerLeaseSchema =
  exact<LiveTerminalControllerLease>()(
    r(S.liveTerminalControllerLeaseEffectSchema),
  );
export const liveTerminalMutationReceiptSchema =
  exact<LiveTerminalMutationReceipt>()(
    r(S.liveTerminalMutationReceiptEffectSchema),
  );
export const liveTerminalMutationOutcomeUnknownSchema =
  exact<LiveTerminalMutationOutcomeUnknown>()(
    r(S.liveTerminalMutationOutcomeUnknownEffectSchema),
  );
export const liveTerminalCreateParametersSchema =
  exact<LiveTerminalCreateParameters>()(
    r(S.liveTerminalCreateParametersEffectSchema),
  );
export const liveTerminalCreateResultSchema = exact<LiveTerminalCreateResult>()(
  r(S.liveTerminalCreateResultEffectSchema),
);
export const liveTerminalObserverAttachParametersSchema =
  exact<LiveTerminalObserverAttachParameters>()(
    r(S.liveTerminalObserverAttachParametersEffectSchema),
  );
export const liveTerminalObserverAttachResultSchema =
  exact<LiveTerminalObserverAttachResult>()(
    r(S.liveTerminalObserverAttachResultEffectSchema),
  );
export const liveTerminalObserverCheckParametersSchema =
  exact<LiveTerminalObserverCheckParameters>()(
    r(S.liveTerminalObserverCheckParametersEffectSchema),
  );
export const liveTerminalObserverCheckResultSchema =
  exact<LiveTerminalObserverCheckResult>()(
    r(S.liveTerminalObserverCheckResultEffectSchema),
  );
export const liveTerminalObserverDetachParametersSchema =
  exact<LiveTerminalObserverDetachParameters>()(
    r(S.liveTerminalObserverDetachParametersEffectSchema),
  );
export const liveTerminalObserverDetachResultSchema =
  exact<LiveTerminalObserverDetachResult>()(
    r(S.liveTerminalObserverDetachResultEffectSchema),
  );
export const liveTerminalObserverResyncParametersSchema =
  exact<LiveTerminalObserverResyncParameters>()(
    r(S.liveTerminalObserverResyncParametersEffectSchema),
  );
export const liveTerminalObserverResyncResultSchema =
  exact<LiveTerminalObserverResyncResult>()(
    r(S.liveTerminalObserverResyncResultEffectSchema),
  );
export const liveTerminalControllerRequestParametersSchema =
  exact<LiveTerminalControllerRequestParameters>()(
    r(S.liveTerminalControllerRequestParametersEffectSchema),
  );
export const liveTerminalControllerRequestResultSchema =
  exact<LiveTerminalControllerRequestResult>()(
    r(S.liveTerminalControllerRequestResultEffectSchema),
  );
export const liveTerminalControllerRequestShowParametersSchema =
  exact<LiveTerminalControllerRequestShowParameters>()(
    r(S.liveTerminalControllerRequestShowParametersEffectSchema),
  );
export const liveTerminalControllerRequestShowResultSchema =
  exact<LiveTerminalControllerRequestShowResult>()(
    r(S.liveTerminalControllerRequestShowResultEffectSchema),
  );
export const liveTerminalControllerAcquireParametersSchema =
  exact<LiveTerminalControllerAcquireParameters>()(
    r(S.liveTerminalControllerAcquireParametersEffectSchema),
  );
export const liveTerminalControllerAcquireResultSchema =
  exact<LiveTerminalControllerAcquireResult>()(
    r(S.liveTerminalControllerAcquireResultEffectSchema),
  );
export const liveTerminalControllerRenewParametersSchema =
  exact<LiveTerminalControllerRenewParameters>()(
    r(S.liveTerminalControllerRenewParametersEffectSchema),
  );
export const liveTerminalControllerRenewResultSchema =
  exact<LiveTerminalControllerRenewResult>()(
    r(S.liveTerminalControllerRenewResultEffectSchema),
  );
export const liveTerminalControllerReleaseParametersSchema =
  exact<LiveTerminalControllerReleaseParameters>()(
    r(S.liveTerminalControllerReleaseParametersEffectSchema),
  );
export const liveTerminalControllerReleaseResultSchema =
  exact<LiveTerminalControllerReleaseResult>()(
    r(S.liveTerminalControllerReleaseResultEffectSchema),
  );
export const liveTerminalWriteParametersSchema =
  exact<LiveTerminalWriteParameters>()(
    r(S.liveTerminalWriteParametersEffectSchema),
  );
export const liveTerminalWriteResultSchema = exact<LiveTerminalWriteResult>()(
  r(S.liveTerminalWriteResultEffectSchema),
);
export const liveTerminalResizeParametersSchema =
  exact<LiveTerminalResizeParameters>()(
    r(S.liveTerminalResizeParametersEffectSchema),
  );
export const liveTerminalResizeResultSchema = exact<LiveTerminalResizeResult>()(
  r(S.liveTerminalResizeResultEffectSchema),
);
export const liveTerminalSignalParametersSchema =
  exact<LiveTerminalSignalParameters>()(
    r(S.liveTerminalSignalParametersEffectSchema),
  );
export const liveTerminalSignalResultSchema = exact<LiveTerminalSignalResult>()(
  r(S.liveTerminalSignalResultEffectSchema),
);
export const liveTerminalCloseParametersSchema =
  exact<LiveTerminalCloseParameters>()(
    r(S.liveTerminalCloseParametersEffectSchema),
  );
export const liveTerminalCloseResultSchema = exact<LiveTerminalCloseResult>()(
  r(S.liveTerminalCloseResultEffectSchema),
);
export const liveTerminalRestartParametersSchema =
  exact<LiveTerminalRestartParameters>()(
    r(S.liveTerminalRestartParametersEffectSchema),
  );
export const liveTerminalRestartResultSchema =
  exact<LiveTerminalRestartResult>()(
    r(S.liveTerminalRestartResultEffectSchema),
  );
export const liveTerminalDeleteParametersSchema =
  exact<LiveTerminalDeleteParameters>()(
    r(S.liveTerminalDeleteParametersEffectSchema),
  );
export const liveTerminalDeleteResultSchema = exact<LiveTerminalDeleteResult>()(
  r(S.liveTerminalDeleteResultEffectSchema),
);
export const liveTerminalReconcileParametersSchema =
  exact<LiveTerminalReconcileParameters>()(
    r(S.liveTerminalReconcileParametersEffectSchema),
  );
export const liveTerminalReconcileResultSchema =
  exact<LiveTerminalReconcileResult>()(
    r(S.liveTerminalReconcileResultEffectSchema),
  );

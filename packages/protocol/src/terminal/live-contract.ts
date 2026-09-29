import type { RuntimeSchema } from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";

import {
  liveTerminalCleanupEffectSchema,
  liveTerminalCloseParametersEffectSchema,
  liveTerminalCloseResultEffectSchema,
  liveTerminalControllerAcquireParametersEffectSchema,
  liveTerminalControllerAcquireResultEffectSchema,
  liveTerminalControllerLeaseEffectSchema,
  liveTerminalControllerReleaseParametersEffectSchema,
  liveTerminalControllerReleaseResultEffectSchema,
  liveTerminalControllerRenewParametersEffectSchema,
  liveTerminalControllerRenewResultEffectSchema,
  liveTerminalControllerRequestEffectSchema,
  liveTerminalControllerRequestParametersEffectSchema,
  liveTerminalControllerRequestResultEffectSchema,
  liveTerminalControllerRequestShowParametersEffectSchema,
  liveTerminalControllerRequestShowResultEffectSchema,
  liveTerminalCreateParametersEffectSchema,
  liveTerminalCreateResultEffectSchema,
  liveTerminalDeleteParametersEffectSchema,
  liveTerminalDeleteResultEffectSchema,
  liveTerminalExecutionCapabilityEffectSchema,
  liveTerminalMutationOutcomeUnknownEffectSchema,
  liveTerminalMutationReceiptEffectSchema,
  liveTerminalObserverAttachParametersEffectSchema,
  liveTerminalObserverAttachResultEffectSchema,
  liveTerminalObserverCheckParametersEffectSchema,
  liveTerminalObserverCheckResultEffectSchema,
  liveTerminalObserverDetachParametersEffectSchema,
  liveTerminalObserverDetachResultEffectSchema,
  liveTerminalObserverEventEffectSchema,
  liveTerminalObserverResyncParametersEffectSchema,
  liveTerminalObserverResyncResultEffectSchema,
  liveTerminalObserverSnapshotEffectSchema,
  liveTerminalOutputChunkEffectSchema,
  liveTerminalReconcileParametersEffectSchema,
  liveTerminalReconcileResultEffectSchema,
  liveTerminalResizeParametersEffectSchema,
  liveTerminalResizeResultEffectSchema,
  liveTerminalRestartParametersEffectSchema,
  liveTerminalRestartResultEffectSchema,
  liveTerminalSessionEffectSchema,
  liveTerminalSignalParametersEffectSchema,
  liveTerminalSignalResultEffectSchema,
  liveTerminalViewportEffectSchema,
  liveTerminalWriteParametersEffectSchema,
  liveTerminalWriteResultEffectSchema,
} from "./live-effect-schema.js";
import type * as Wire from "./live-types.js";

const exactRuntimeSchema =
  <TPublic>() =>
  <TInferred extends TPublic>(
    schema: RuntimeSchema<TInferred>,
    ..._reverseProof: [TPublic] extends [TInferred] ? [] : [never]
  ): RuntimeSchema<TPublic> =>
    schema;

const runtime = makeEffectRuntimeSchema;

export const liveTerminalViewportSchema =
  exactRuntimeSchema<Wire.LiveTerminalViewport>()(
    runtime(liveTerminalViewportEffectSchema),
  );
export const liveTerminalExecutionCapabilitySchema =
  exactRuntimeSchema<Wire.LiveTerminalExecutionCapability>()(
    runtime(liveTerminalExecutionCapabilityEffectSchema),
  );
export const liveTerminalCleanupSchema =
  exactRuntimeSchema<Wire.LiveTerminalCleanup>()(
    runtime(liveTerminalCleanupEffectSchema),
  );
export const liveTerminalSessionSchema =
  exactRuntimeSchema<Wire.LiveTerminalSession>()(
    runtime(liveTerminalSessionEffectSchema),
  );
export const liveTerminalOutputChunkSchema =
  exactRuntimeSchema<Wire.LiveTerminalOutputChunk>()(
    runtime(liveTerminalOutputChunkEffectSchema),
  );
export const liveTerminalObserverEventSchema =
  exactRuntimeSchema<Wire.LiveTerminalObserverEvent>()(
    runtime(liveTerminalObserverEventEffectSchema),
  );
export const liveTerminalObserverSnapshotSchema =
  exactRuntimeSchema<Wire.LiveTerminalObserverSnapshot>()(
    runtime(liveTerminalObserverSnapshotEffectSchema),
  );
export const liveTerminalControllerRequestSchema =
  exactRuntimeSchema<Wire.LiveTerminalControllerRequest>()(
    runtime(liveTerminalControllerRequestEffectSchema),
  );
export const liveTerminalControllerLeaseSchema =
  exactRuntimeSchema<Wire.LiveTerminalControllerLease>()(
    runtime(liveTerminalControllerLeaseEffectSchema),
  );
export const liveTerminalMutationReceiptSchema =
  exactRuntimeSchema<Wire.LiveTerminalMutationReceipt>()(
    runtime(liveTerminalMutationReceiptEffectSchema),
  );
export const liveTerminalMutationOutcomeUnknownSchema =
  exactRuntimeSchema<Wire.LiveTerminalMutationOutcomeUnknown>()(
    runtime(liveTerminalMutationOutcomeUnknownEffectSchema),
  );
export const liveTerminalCreateParametersSchema =
  exactRuntimeSchema<Wire.LiveTerminalCreateParameters>()(
    runtime(liveTerminalCreateParametersEffectSchema),
  );
export const liveTerminalCreateResultSchema =
  exactRuntimeSchema<Wire.LiveTerminalCreateResult>()(
    runtime(liveTerminalCreateResultEffectSchema),
  );
export const liveTerminalObserverAttachParametersSchema =
  exactRuntimeSchema<Wire.LiveTerminalObserverAttachParameters>()(
    runtime(liveTerminalObserverAttachParametersEffectSchema),
  );
export const liveTerminalObserverAttachResultSchema =
  exactRuntimeSchema<Wire.LiveTerminalObserverAttachResult>()(
    runtime(liveTerminalObserverAttachResultEffectSchema),
  );
export const liveTerminalObserverCheckParametersSchema =
  exactRuntimeSchema<Wire.LiveTerminalObserverCheckParameters>()(
    runtime(liveTerminalObserverCheckParametersEffectSchema),
  );
export const liveTerminalObserverCheckResultSchema =
  exactRuntimeSchema<Wire.LiveTerminalObserverCheckResult>()(
    runtime(liveTerminalObserverCheckResultEffectSchema),
  );
export const liveTerminalObserverDetachParametersSchema =
  exactRuntimeSchema<Wire.LiveTerminalObserverDetachParameters>()(
    runtime(liveTerminalObserverDetachParametersEffectSchema),
  );
export const liveTerminalObserverDetachResultSchema =
  exactRuntimeSchema<Wire.LiveTerminalObserverDetachResult>()(
    runtime(liveTerminalObserverDetachResultEffectSchema),
  );
export const liveTerminalObserverResyncParametersSchema =
  exactRuntimeSchema<Wire.LiveTerminalObserverResyncParameters>()(
    runtime(liveTerminalObserverResyncParametersEffectSchema),
  );
export const liveTerminalObserverResyncResultSchema =
  exactRuntimeSchema<Wire.LiveTerminalObserverResyncResult>()(
    runtime(liveTerminalObserverResyncResultEffectSchema),
  );
export const liveTerminalControllerRequestParametersSchema =
  exactRuntimeSchema<Wire.LiveTerminalControllerRequestParameters>()(
    runtime(liveTerminalControllerRequestParametersEffectSchema),
  );
export const liveTerminalControllerRequestResultSchema =
  exactRuntimeSchema<Wire.LiveTerminalControllerRequestResult>()(
    runtime(liveTerminalControllerRequestResultEffectSchema),
  );
export const liveTerminalControllerRequestShowParametersSchema =
  exactRuntimeSchema<Wire.LiveTerminalControllerRequestShowParameters>()(
    runtime(liveTerminalControllerRequestShowParametersEffectSchema),
  );
export const liveTerminalControllerRequestShowResultSchema =
  exactRuntimeSchema<Wire.LiveTerminalControllerRequestShowResult>()(
    runtime(liveTerminalControllerRequestShowResultEffectSchema),
  );
export const liveTerminalControllerAcquireParametersSchema =
  exactRuntimeSchema<Wire.LiveTerminalControllerAcquireParameters>()(
    runtime(liveTerminalControllerAcquireParametersEffectSchema),
  );
export const liveTerminalControllerAcquireResultSchema =
  exactRuntimeSchema<Wire.LiveTerminalControllerAcquireResult>()(
    runtime(liveTerminalControllerAcquireResultEffectSchema),
  );
export const liveTerminalControllerRenewParametersSchema =
  exactRuntimeSchema<Wire.LiveTerminalControllerRenewParameters>()(
    runtime(liveTerminalControllerRenewParametersEffectSchema),
  );
export const liveTerminalControllerRenewResultSchema =
  exactRuntimeSchema<Wire.LiveTerminalControllerRenewResult>()(
    runtime(liveTerminalControllerRenewResultEffectSchema),
  );
export const liveTerminalControllerReleaseParametersSchema =
  exactRuntimeSchema<Wire.LiveTerminalControllerReleaseParameters>()(
    runtime(liveTerminalControllerReleaseParametersEffectSchema),
  );
export const liveTerminalControllerReleaseResultSchema =
  exactRuntimeSchema<Wire.LiveTerminalControllerReleaseResult>()(
    runtime(liveTerminalControllerReleaseResultEffectSchema),
  );
export const liveTerminalWriteParametersSchema =
  exactRuntimeSchema<Wire.LiveTerminalWriteParameters>()(
    runtime(liveTerminalWriteParametersEffectSchema),
  );
export const liveTerminalWriteResultSchema =
  exactRuntimeSchema<Wire.LiveTerminalWriteResult>()(
    runtime(liveTerminalWriteResultEffectSchema),
  );
export const liveTerminalResizeParametersSchema =
  exactRuntimeSchema<Wire.LiveTerminalResizeParameters>()(
    runtime(liveTerminalResizeParametersEffectSchema),
  );
export const liveTerminalResizeResultSchema =
  exactRuntimeSchema<Wire.LiveTerminalResizeResult>()(
    runtime(liveTerminalResizeResultEffectSchema),
  );
export const liveTerminalSignalParametersSchema =
  exactRuntimeSchema<Wire.LiveTerminalSignalParameters>()(
    runtime(liveTerminalSignalParametersEffectSchema),
  );
export const liveTerminalSignalResultSchema =
  exactRuntimeSchema<Wire.LiveTerminalSignalResult>()(
    runtime(liveTerminalSignalResultEffectSchema),
  );
export const liveTerminalCloseParametersSchema =
  exactRuntimeSchema<Wire.LiveTerminalCloseParameters>()(
    runtime(liveTerminalCloseParametersEffectSchema),
  );
export const liveTerminalCloseResultSchema =
  exactRuntimeSchema<Wire.LiveTerminalCloseResult>()(
    runtime(liveTerminalCloseResultEffectSchema),
  );
export const liveTerminalRestartParametersSchema =
  exactRuntimeSchema<Wire.LiveTerminalRestartParameters>()(
    runtime(liveTerminalRestartParametersEffectSchema),
  );
export const liveTerminalRestartResultSchema =
  exactRuntimeSchema<Wire.LiveTerminalRestartResult>()(
    runtime(liveTerminalRestartResultEffectSchema),
  );
export const liveTerminalDeleteParametersSchema =
  exactRuntimeSchema<Wire.LiveTerminalDeleteParameters>()(
    runtime(liveTerminalDeleteParametersEffectSchema),
  );
export const liveTerminalDeleteResultSchema =
  exactRuntimeSchema<Wire.LiveTerminalDeleteResult>()(
    runtime(liveTerminalDeleteResultEffectSchema),
  );
export const liveTerminalReconcileParametersSchema =
  exactRuntimeSchema<Wire.LiveTerminalReconcileParameters>()(
    runtime(liveTerminalReconcileParametersEffectSchema),
  );
export const liveTerminalReconcileResultSchema =
  exactRuntimeSchema<Wire.LiveTerminalReconcileResult>()(
    runtime(liveTerminalReconcileResultEffectSchema),
  );

export * from "./live-policy.js";
export type * from "./live-types.js";
export {
  LIVE_TERMINAL_EVENT_SCHEMA_VERSION,
  LIVE_TERMINAL_MUTATION_SCHEMA_VERSION,
  LIVE_TERMINAL_SCHEMA_VERSION,
} from "./live-version.js";

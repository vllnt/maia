import * as Schema from "effect/Schema";

import {
  liveTerminalControllerAcquireParametersEffectSchema,
  liveTerminalControllerAcquireResultEffectSchema,
  liveTerminalControllerReleaseParametersEffectSchema,
  liveTerminalControllerReleaseResultEffectSchema,
  liveTerminalControllerRenewParametersEffectSchema,
  liveTerminalControllerRenewResultEffectSchema,
  liveTerminalControllerRequestParametersEffectSchema,
  liveTerminalControllerRequestResultEffectSchema,
  liveTerminalControllerRequestShowParametersEffectSchema,
  liveTerminalControllerRequestShowResultEffectSchema,
} from "./controller/effect-schema.js";
import {
  liveTerminalCloseParametersEffectSchema,
  liveTerminalCloseResultEffectSchema,
  liveTerminalCreateResultEffectSchema,
  liveTerminalDeleteParametersEffectSchema,
  liveTerminalDeleteResultEffectSchema,
  liveTerminalResizeParametersEffectSchema,
  liveTerminalResizeResultEffectSchema,
  liveTerminalRestartParametersEffectSchema,
  liveTerminalRestartResultEffectSchema,
  liveTerminalSignalParametersEffectSchema,
  liveTerminalSignalResultEffectSchema,
  liveTerminalWriteParametersEffectSchema,
  liveTerminalWriteResultEffectSchema,
} from "./mutation/effect-schema.js";
import {
  liveTerminalObserverAttachParametersEffectSchema,
  liveTerminalObserverAttachResultEffectSchema,
  liveTerminalObserverCheckParametersEffectSchema,
  liveTerminalObserverCheckResultEffectSchema,
  liveTerminalObserverDetachParametersEffectSchema,
  liveTerminalObserverDetachResultEffectSchema,
  liveTerminalObserverResyncParametersEffectSchema,
  liveTerminalObserverResyncResultEffectSchema,
} from "./observer/effect-schema.js";
import {
  liveTerminalReconcileParametersEffectSchema,
  liveTerminalReconcileResultEffectSchema,
} from "./reconcile/effect-schema.js";

export const liveTerminalRequestPayloadEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("terminal.observer.attach"),
    parameters: liveTerminalObserverAttachParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("terminal.observer.check"),
    parameters: liveTerminalObserverCheckParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("terminal.observer.detach"),
    parameters: liveTerminalObserverDetachParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("terminal.observer.resync"),
    parameters: liveTerminalObserverResyncParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("terminal.controller.request"),
    parameters: liveTerminalControllerRequestParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("terminal.controller.request.show"),
    parameters: liveTerminalControllerRequestShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("terminal.controller.acquire"),
    parameters: liveTerminalControllerAcquireParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("terminal.controller.renew"),
    parameters: liveTerminalControllerRenewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("terminal.controller.release"),
    parameters: liveTerminalControllerReleaseParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("terminal.input.write"),
    parameters: liveTerminalWriteParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("terminal.session.resize"),
    parameters: liveTerminalResizeParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("terminal.session.signal"),
    parameters: liveTerminalSignalParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("terminal.session.close"),
    parameters: liveTerminalCloseParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("terminal.session.restart"),
    parameters: liveTerminalRestartParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("terminal.session.delete"),
    parameters: liveTerminalDeleteParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("terminal.mutation.reconcile"),
    parameters: liveTerminalReconcileParametersEffectSchema,
  }),
]);

export const liveTerminalSuccessResultEffectSchema = Schema.Union([
  liveTerminalCreateResultEffectSchema,
  liveTerminalObserverAttachResultEffectSchema,
  liveTerminalObserverCheckResultEffectSchema,
  liveTerminalObserverDetachResultEffectSchema,
  liveTerminalObserverResyncResultEffectSchema,
  liveTerminalControllerRequestResultEffectSchema,
  liveTerminalControllerRequestShowResultEffectSchema,
  liveTerminalControllerAcquireResultEffectSchema,
  liveTerminalControllerRenewResultEffectSchema,
  liveTerminalControllerReleaseResultEffectSchema,
  liveTerminalWriteResultEffectSchema,
  liveTerminalResizeResultEffectSchema,
  liveTerminalSignalResultEffectSchema,
  liveTerminalCloseResultEffectSchema,
  liveTerminalRestartResultEffectSchema,
  liveTerminalDeleteResultEffectSchema,
  liveTerminalReconcileResultEffectSchema,
]);

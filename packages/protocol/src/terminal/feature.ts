import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

import {
  TERMINAL_CONTROLLER_ACQUIRE_OPERATION,
  TERMINAL_CONTROLLER_RELEASE_OPERATION,
  TERMINAL_CONTROLLER_RENEW_OPERATION,
  TERMINAL_CONTROLLER_REQUEST_OPERATION,
  TERMINAL_CONTROLLER_REQUEST_SHOW_OPERATION,
} from "./operations/controller/index.js";
import {
  TERMINAL_OBSERVER_ATTACH_OPERATION,
  TERMINAL_OBSERVER_CHECK_OPERATION,
  TERMINAL_OBSERVER_DETACH_OPERATION,
  TERMINAL_OBSERVER_RESYNC_OPERATION,
} from "./operations/observer/index.js";
import {
  TERMINAL_INPUT_WRITE_OPERATION,
  TERMINAL_MUTATION_RECONCILE_OPERATION,
  TERMINAL_SESSION_CLOSE_OPERATION,
  TERMINAL_SESSION_DELETE_OPERATION,
  TERMINAL_SESSION_RESIZE_OPERATION,
  TERMINAL_SESSION_RESTART_OPERATION,
  TERMINAL_SESSION_SIGNAL_OPERATION,
} from "./operations/session/index.js";
import {
  TERMINAL_CREATE_OPERATION,
  TERMINAL_EVENTS_LIST_OPERATION,
  TERMINAL_LIST_OPERATION,
  TERMINAL_READ_OPERATION,
  TERMINAL_SCREEN_OPERATION,
  TERMINAL_SHOW_OPERATION,
  TERMINAL_WAIT_OPERATION,
} from "./operations/workspace/index.js";

/**
 * Workspace terminals. Creating one is consequential: Desktop sends its input
 * without a native sheet (D-076), so the shell itself is the confirmed grant.
 *
 * Each operation's descriptor is the one in its own file under
 * `operations/`: `workspace/` the Workspace terminal's creation and reads,
 * `controller/` the controller requests and leases, `session/` the changes
 * a controller makes to a live terminal and the reconciliation of an unknown
 * outcome, `observer/` the observer attachments. This list fixes their
 * registry order.
 */
export const TERMINAL_FEATURE_OPERATIONS = [
  TERMINAL_CREATE_OPERATION,
  TERMINAL_LIST_OPERATION,
  TERMINAL_SHOW_OPERATION,
  TERMINAL_EVENTS_LIST_OPERATION,
  TERMINAL_READ_OPERATION,
  TERMINAL_SCREEN_OPERATION,
  TERMINAL_WAIT_OPERATION,
  TERMINAL_CONTROLLER_REQUEST_OPERATION,
  TERMINAL_CONTROLLER_REQUEST_SHOW_OPERATION,
  TERMINAL_CONTROLLER_ACQUIRE_OPERATION,
  TERMINAL_CONTROLLER_RELEASE_OPERATION,
  TERMINAL_INPUT_WRITE_OPERATION,
  TERMINAL_SESSION_RESIZE_OPERATION,
  TERMINAL_SESSION_SIGNAL_OPERATION,
  TERMINAL_SESSION_CLOSE_OPERATION,
  TERMINAL_CONTROLLER_RENEW_OPERATION,
  TERMINAL_MUTATION_RECONCILE_OPERATION,
  TERMINAL_OBSERVER_ATTACH_OPERATION,
  TERMINAL_OBSERVER_CHECK_OPERATION,
  TERMINAL_OBSERVER_DETACH_OPERATION,
  TERMINAL_OBSERVER_RESYNC_OPERATION,
  TERMINAL_SESSION_DELETE_OPERATION,
  TERMINAL_SESSION_RESTART_OPERATION,
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const TERMINAL_FEATURE: MaiaOperationsFeature<
  "terminal",
  typeof TERMINAL_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "terminal",
  operations: TERMINAL_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/terminal/v1",
});

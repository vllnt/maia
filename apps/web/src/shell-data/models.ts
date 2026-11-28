import {
  type ConnectionUsageShowResult,
  sessionEffortLevels,
} from "@maiaos/sdk";

import type { PickerExecutor, PickerOptions } from "../preview-shell";
import { executorNameOf } from "../preview-shell/executor-icon";

import { glyphOf } from "./rows";

/** The executor id of an AI gateway account: the one kind whose models the Node lists (`connection.models.list`). */
export const GATEWAY_EXECUTOR = "gateway";

/** The model ids each gateway account listed, by connection id; an account that listed none is absent. */
export type ModelLists = ReadonlyMap<string, readonly string[]>;

/**
 * Whether the Node lists this account's models: an enabled gateway. The Node
 * refuses `connection.models.list` for a vendor account and for a disabled
 * gateway (`configuration_invalid`, an HTTP 500 today), so the page never asks.
 */
export const listsModels = (connection: {
  readonly executor: string;
  readonly state: string;
}): boolean =>
  connection.executor === GATEWAY_EXECUTOR && connection.state === "enabled";

/** The enabled gateway accounts of the Node, whose models the page reads. */
export const gatewaysOf = (usage: readonly ConnectionUsageShowResult[] = []) =>
  usage
    .map(({ connection }) => connection)
    .filter(listsModels)
    .map(({ connectionId }) => connectionId);

/** The model ids the Node's accounts listed for each executor, in the order the accounts list them, each once. */
const modelsByExecutor = (
  usage: readonly ConnectionUsageShowResult[],
  lists: ModelLists,
): ReadonlyMap<string, readonly string[]> => {
  const byExecutor = new Map<string, readonly string[]>();
  usage.forEach(({ connection }) => {
    const listed = lists.get(connection.connectionId) ?? [];
    if (listed.length === 0) return;
    const before = byExecutor.get(connection.executor) ?? [];
    byExecutor.set(connection.executor, [...new Set([...before, ...listed])]);
  });
  return byExecutor;
};

/** The name an executor shows: its vendor mark's name, "AI gateway", or its id. */
const labelOf = (id: string) =>
  id === GATEWAY_EXECUTOR ? "AI gateway" : executorNameOf(id);

/**
 * The picker's options from the Node's accounts (`connection.usage.show`):
 * each executor an account runs on, once, in the order the accounts list
 * them, with the effort levels the protocol defines for it and the models
 * the Node listed for it. No account offers nothing.
 */
export const pickerOptionsOf = (
  usage: readonly ConnectionUsageShowResult[] = [],
  lists: ModelLists = new Map(),
): PickerOptions | undefined => {
  const byExecutor = modelsByExecutor(usage, lists);
  const ids = [...new Set(usage.map(({ connection }) => connection.executor))];
  if (ids.length === 0) return undefined;
  return {
    executors: ids.map((id): PickerExecutor => ({
      efforts: sessionEffortLevels(id),
      glyph: glyphOf(id),
      id,
      label: labelOf(id),
      models: byExecutor.get(id) ?? [],
    })),
  };
};

import {
  type ConnectionUsageShowResult,
  sessionAcceptsModel,
  sessionEffortLevels,
} from "@maiaos/sdk";

import type { PickerExecutor, PickerOptions } from "../../preview-shell";
import { executorNameOf } from "../../preview-shell/executor-icon";
import { glyphOf } from "../rows";

/** The executor id of an AI gateway account. */
export const GATEWAY_EXECUTOR = "gateway";

/** The model ids each account listed, by connection id; an account that listed none is absent. */
export type ModelLists = ReadonlyMap<string, readonly string[]>;

/**
 * Whether the Node lists this account's models (`connection.models.list`):
 * an enabled gateway, or an enabled account of a vendor CLI that takes a
 * model (Claude Code, Codex). The Node refuses a disabled account
 * (`configuration_invalid`), so the page never asks for one.
 */
export const listsModels = (connection: {
  readonly executor: string;
  readonly state: string;
}): boolean =>
  connection.state === "enabled" &&
  (connection.executor === GATEWAY_EXECUTOR ||
    sessionAcceptsModel(connection.executor));

/** The enabled gateway accounts of the Node, whose models the page snapshot reads. */
export const gatewaysOf = (usage: readonly ConnectionUsageShowResult[] = []) =>
  usage
    .map(({ connection }) => connection)
    .filter(
      (connection) =>
        connection.executor === GATEWAY_EXECUTOR && listsModels(connection),
    )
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
 * the Node listed for it, and the MCP servers the Node registered. No
 * account offers nothing.
 */
export const pickerOptionsOf = (
  usage: readonly ConnectionUsageShowResult[] = [],
  lists: ModelLists = new Map(),
  mcpServers: readonly string[] = [],
): PickerOptions | undefined => {
  const byExecutor = modelsByExecutor(usage, lists);
  const ids = [...new Set(usage.map(({ connection }) => connection.executor))];
  if (ids.length === 0) return undefined;
  return {
    executors: ids.map((id): PickerExecutor => ({
      ...(sessionAcceptsModel(id) ? { anyModel: true as const } : {}),
      efforts: sessionEffortLevels(id),
      glyph: glyphOf(id),
      id,
      label: labelOf(id),
      models: byExecutor.get(id) ?? [],
    })),
    ...(mcpServers.length === 0 ? {} : { mcpServers }),
  };
};

import {
  isVendorExecutorId,
  SESSION_EFFORT_LEVELS,
  SESSION_PERMISSION_MODES,
  type SessionCreateParameters,
  type SessionToolGroup,
} from "@maiaos/protocol";

import type { SessionCreateFields } from "../../../../frame";
import { worktreeRequestOf } from "../../worktree";
import {
  effortsFor,
  executorIn,
  modelAccountOf,
  type PickerChoice,
  type PickerOffer,
  TOOL_GROUPS,
} from "../offer";

const TOOL_GROUP_SET: ReadonlySet<string> = new Set(TOOL_GROUPS);

type Effort = NonNullable<SessionCreateParameters["effort"]>;
type Permission = NonNullable<SessionCreateParameters["permission"]>;

/** The `session.create` fields a choice sets; the caller adds the command, Workspace and revision. */
export type { SessionCreateFields } from "../../../../frame";

const EFFORTS: ReadonlySet<string> = new Set(
  Object.values(SESSION_EFFORT_LEVELS).flat(),
);
const PERMISSIONS: ReadonlySet<string> = new Set(
  Object.values(SESSION_PERMISSION_MODES).flat(),
);

const isEffort = (value: string): value is Effort => EFFORTS.has(value);
const isPermission = (value: string): value is Permission =>
  PERMISSIONS.has(value);

/** A value the executor still defines and the protocol names, else none. */
const definedBy = <TValue extends string>(
  value: string | undefined,
  allowed: readonly string[] | undefined,
  named: (value: string) => value is TValue,
): TValue | undefined =>
  value !== undefined && (allowed ?? []).includes(value) && named(value)
    ? value
    : undefined;

/**
 * Where the Session runs: its own worktree, or this checkout with a vendor
 * permission mode under host authority. The protocol takes no host
 * authority with a worktree, so a worktree sends no permission.
 */
const placementOf = (
  choice: PickerChoice,
  permission: Permission | undefined,
): Pick<SessionCreateFields, "hostAuthority" | "permission" | "worktree"> => {
  if (choice.checkout === "worktree")
    return { worktree: worktreeRequestOf(choice) };
  return permission === undefined
    ? {}
    : { hostAuthority: true as const, permission };
};

const isToolGroup = (value: string): value is SessionToolGroup =>
  TOOL_GROUP_SET.has(value);

/**
 * The tool set a new Session starts with: the groups the protocol names, and
 * the servers the Node still registers, for Claude Code or Codex alone.
 */
const toolSetOf = (
  choice: PickerChoice,
  options: PickerOffer,
  hostAuthority: boolean,
): Pick<SessionCreateFields, "mcpServers" | "tools"> => {
  const tools = (choice.tools ?? []).filter(isToolGroup);
  const servers =
    !hostAuthority && isVendorExecutorId(choice.executor)
      ? (choice.mcpServers ?? []).filter((name) =>
          (options.mcpServers ?? []).includes(name),
        )
      : [];
  return {
    ...(servers.length === 0 ? {} : { mcpServers: servers }),
    ...(tools.length === 0 ? {} : { tools }),
  };
};

/**
 * What a new Session's `session.create` carries from the picker, within the
 * protocol's rules: a model with the executor's account alone, an effort
 * the executor defines, a permission mode with host authority alone, and a
 * worktree without host authority. Machine placement has no field yet (G12),
 * so the machine never reaches it.
 */
export const sessionCreateFieldsOf = (
  choice: PickerChoice,
  options: PickerOffer,
): SessionCreateFields => {
  const executor = executorIn(options, choice.executor);
  const connectionId = modelAccountOf(executor, choice.model);
  const effort = definedBy(
    choice.effort,
    effortsFor(executor, choice.model),
    isEffort,
  );
  const placement = placementOf(
    choice,
    definedBy(choice.permission, executor?.permissions, isPermission),
  );
  return {
    ...(connectionId === undefined ? {} : { connectionId }),
    ...(effort === undefined ? {} : { effort }),
    ...(choice.executor === "" || executor?.connectionOnly === true
      ? {}
      : { executor: choice.executor }),
    ...(choice.model === undefined || connectionId === undefined
      ? {}
      : { model: choice.model }),
    ...placement,
    ...toolSetOf(choice, options, placement.hostAuthority === true),
  };
};

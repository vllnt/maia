import type {
  ConnectionSystemConfirmResult,
  ConnectionSystemPreviewResult,
} from "@maiaos/sdk";

import { nodeLocal } from "../node-call/index.js";

import { planText, type SetupPlan as FilePlan } from "./plan/index.js";
import { type ProjectApplied, projectAppliedText } from "./project/index.js";

/**
 * The Node's preview and what the CLI adds: notes on a requested cap it
 * cannot apply, and the plan: each step, the Project's too, and one digest.
 */
export type SetupPlan = ConnectionSystemPreviewResult & {
  readonly notes?: readonly string[];
  readonly plan: FilePlan;
};

const markExecutable = <
  TItem extends { readonly executable?: { readonly path: string } },
>(
  item: TItem,
) =>
  item.executable === undefined
    ? item
    : { ...item, executable: nodeLocal(item.executable) };

export const markPreview = (preview: SetupPlan) => ({
  ...preview,
  items: preview.items.map(markExecutable),
  ...(preview.integrations === undefined
    ? {}
    : { integrations: preview.integrations.map(markExecutable) }),
});

type SetupItem = ConnectionSystemPreviewResult["items"][number];
type IntegrationItem = NonNullable<
  ConnectionSystemPreviewResult["integrations"]
>[number];

const SKIPPED = new Map<NonNullable<SetupItem["reason"]>, string>([
  ["approval-unavailable", "this Node cannot approve vendor executables"],
  ["auth-unknown", "Maia could not read its sign-in"],
  [
    "env-key-endpoint",
    "its custom endpoint reads a key variable, which Maia Sessions do not pass",
  ],
  ["missing", "not installed"],
  ["name-taken", "the default account names are taken"],
  [
    "not-on-node-path",
    "not on the Node's PATH; start the Node from a shell that finds it",
  ],
  [
    "settings-endpoint",
    "its custom endpoint lives in ~/.claude/settings.json, which Maia's Claude Sessions do not load",
  ],
  ["signed-out", "signed out; sign in with the CLI itself first"],
]);

export const skipText = (item: IntegrationItem | SetupItem): string => {
  const hint = "endpoint" in item ? item.endpoint?.hint : undefined;
  return `${SKIPPED.get(item.reason ?? "missing") ?? ""}${hint === undefined ? "" : `; ${hint}`}`;
};

/**
 * Why setup skipped a CLI, with the command its plan step names for a
 * person (`claude auth login`, say), so a `--json` refusal says what to run
 * as the text plan does.
 */
export const withCommand = (
  plan: FilePlan,
  item: IntegrationItem | SetupItem,
): string => {
  const said = skipText(item);
  const command = plan.steps.find(
    (step) => step.executor === item.executor,
  )?.command;
  return command === undefined || said.includes(command)
    ? said
    : `${said}; run '${command}'`;
};

const itemText = (item: SetupItem): string => {
  if (item.reason !== undefined)
    return `  ${item.executor}: skipped, ${skipText(item)}\n`;
  const { connection, endpoint, executable, executor } = item;
  const account =
    connection?.action === "create"
      ? `create account ${connection.name} (system default, ${String(connection.maxConcurrentSessions)} Sessions)`
      : `use account ${connection?.name ?? ""} (${String(connection?.maxConcurrentSessions ?? "")} Sessions)`;
  const approval =
    executable?.action === "approve"
      ? `approve ${executable.path}`
      : "executable already approved";
  const through = endpoint === undefined ? "" : `, through ${endpoint.host}`;
  return `  ${executor} ${executable?.version ?? ""}: ${account}; ${approval}${through}\n`;
};

const integrationItemText = (item: IntegrationItem): string => {
  if (item.executable === undefined)
    return `  ${item.executor}: skipped, ${skipText(item)}\n`;
  return `  ${item.executor}: ${item.executable.action === "approve" ? `approve ${item.executable.path}` : "executable already approved"}\n`;
};

export const hasWork = (preview: SetupPlan): boolean =>
  preview.plan.steps.some((step) => step.state === "change");

export const previewText = (preview: SetupPlan): string =>
  `Maia uses the installed CLIs as they are, with your own login and config:\n${preview.items.map(itemText).join("")}${(preview.integrations ?? []).map(integrationItemText).join("")}${(preview.notes ?? []).map((note) => `  note: ${note}\n`).join("")}${planText(preview.plan)}`;

/**
 * `--max-sessions` sizes an account setup creates. An existing account keeps
 * its cap, which `connection capacity set` changes, so say so.
 */
export const withCapacityNotes = (
  plan: ConnectionSystemPreviewResult,
  requested: number | undefined,
): ConnectionSystemPreviewResult & { readonly notes?: readonly string[] } => {
  const notes = plan.items.flatMap(({ connection, reason }) =>
    requested === undefined ||
    reason !== undefined ||
    connection?.action !== "existing" ||
    connection.maxConcurrentSessions === requested
      ? []
      : [
          `existing account ${connection.name} keeps Sessions<=${String(connection.maxConcurrentSessions)}, not ${String(requested)}; use 'maia connection capacity set ${connection.name} --max-sessions ${String(requested)} --expected-revision <revision>' to change it.`,
        ],
  );
  return notes.length === 0 ? plan : { ...plan, notes };
};

/** What the accounts and the Project steps did; `plan` names the Project. */
export type Applied = {
  readonly project?: ProjectApplied;
  readonly result: ConnectionSystemConfirmResult;
};

export const confirmedText = (
  { project, result }: Applied,
  plan?: FilePlan,
): string =>
  `${result.items
    .map(
      (item) =>
        `${item.executor}: account ${item.connection.name} (${item.connection.connectionId})${item.connectionReceipt === undefined ? "" : ", created"}${item.approvalReceipt === undefined ? "" : ", executable approved"}\n`,
    )
    .join("")}${(result.integrations ?? [])
    .map(
      (item) =>
        `${item.executor}: executable ${item.approvalReceipt === undefined ? "already approved" : "approved"}\n`,
    )
    .join(
      "",
    )}${project === undefined || plan === undefined ? "" : projectAppliedText(plan, project)}` ||
  "Nothing changed.\n";

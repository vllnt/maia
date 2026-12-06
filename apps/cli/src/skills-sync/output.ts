import type {
  ProtocolError,
  SkillsSyncFanOutConfirm,
  SkillsSyncFanOutPreview,
  SkillsSyncNodeConfirm,
  SkillsSyncNodePreview,
  SkillsSyncNodeShown,
} from "@maiaos/sdk";

import { cell, formatRows, tab } from "../command-line/emit/index.js";
import { LOCAL_NODE } from "../command-line/input/index.js";

/** What a leaf changes: a set to apply, or the Node's previous pin. */
export type SkillsSyncKind = "apply" | "rollback";

/** The command a fan-out answers, so a preview piped back to confirm names its purpose. */
type Identity = {
  readonly commandId: string;
  readonly kind: SkillsSyncKind;
  readonly workspace: string;
};

export type SkillsSyncShowOutput = {
  readonly method: "skills.sync.show";
  readonly nodes: readonly SkillsSyncNodeShown<ProtocolError>[];
  readonly workspace: string;
};

export type SkillsSyncPreviewOutput = Identity &
  SkillsSyncFanOutPreview<ProtocolError> & {
    readonly method: "skills.sync.preview";
  };

export type SkillsSyncConfirmOutput = Identity &
  SkillsSyncFanOutConfirm<ProtocolError> & {
    readonly method: "skills.sync.confirm";
  };

export type SkillsSyncOutput =
  SkillsSyncConfirmOutput | SkillsSyncPreviewOutput | SkillsSyncShowOutput;

/** JSON output is the SDK's fan-out result with the command it answers. */
export type CliSkillsSyncResult = {
  readonly command: SkillsSyncOutput["method"];
  readonly result: SkillsSyncOutput;
};

const errorText = ({ code, message }: ProtocolError): string =>
  cell(`${code}: ${message}`);

const shortDigest = (digest: string): string => digest.slice(0, 19);

const quote = (value: string): string =>
  /^[\w./:@+=-]+$/u.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

const nodeFlag = (node: string): string =>
  node === LOCAL_NODE ? "" : `--node ${node} `;

const SHOW_TABLE = {
  empty: "No Node was asked.",
  headers: ["NODE", "STATE", "REVISION", "PIN", "DETAIL"],
} as const;

const showRow = (entry: SkillsSyncNodeShown<ProtocolError>): string => {
  if (entry.outcome === "failed")
    return tab([cell(entry.node), "failed", "-", "-", errorText(entry.error)]);
  const { node, shown } = entry;
  const edits = shown.skills.filter(({ state }) => state !== "in_sync");
  return tab([
    cell(node),
    shown.tampered ? `${shown.state} (pin tampered)` : shown.state,
    shown.revision,
    shown.pin === undefined ? "-" : shortDigest(shown.pin.digest),
    edits.length === 0
      ? "-"
      : edits.map(({ name, state }) => `${name} ${state}`).join(", "),
  ]);
};

const MAIA_SKILLS_TABLE = {
  empty: "",
  headers: ["NODE", "MAIA SKILL", "VERSION", "HARNESSES"],
} as const;

type Shown = Extract<SkillsSyncNodeShown<ProtocolError>, { outcome: "shown" }>;
type MaiaSkill = NonNullable<Shown["shown"]["maiaSkills"]>[number];

/** `claude-code installed`, `codex-cli outdated v1` or `codex-cli edited`. */
const copyText = (copy: MaiaSkill["harnesses"][number]): string =>
  "version" in copy && copy.state === "outdated"
    ? `${copy.id} outdated v${String(copy.version)}`
    : `${copy.id} ${copy.state}`;

const maiaSkillRows = (entry: SkillsSyncNodeShown<ProtocolError>) =>
  entry.outcome === "failed"
    ? []
    : (entry.shown.maiaSkills ?? []).map((skill) =>
        tab([
          cell(entry.node),
          skill.name,
          `v${String(skill.version)}`,
          skill.harnesses.map(copyText).join(", "),
        ]),
      );

/** Maia's own skills in each harness, for the Nodes that report them. */
const maiaSkillsText = (
  nodes: readonly SkillsSyncNodeShown<ProtocolError>[],
): string => {
  const rows = nodes.flatMap(maiaSkillRows);
  return rows.length === 0
    ? ""
    : `\n${formatRows(rows, (row) => row, MAIA_SKILLS_TABLE)}`;
};

const PREVIEW_TABLE = {
  empty: "No Node was asked.",
  headers: ["NODE", "OUTCOME", "STANDING", "DETAIL"],
} as const;

const countText = (count: number, noun: string): string =>
  `${String(count)} ${noun}${count === 1 ? "" : "s"}`;

const previewDetail = (
  entry: Exclude<SkillsSyncNodePreview<ProtocolError>, { outcome: "failed" }>,
): string => {
  const { changes, conflicts } = entry.preview.plan;
  if (conflicts.length > 0)
    return `a local edit is in the way: ${conflicts
      .map(({ name, reason }) => `${name} ${reason}`)
      .join(", ")}`;
  return countText(changes.length, "change");
};

const previewRow = (entry: SkillsSyncNodePreview<ProtocolError>): string => {
  if (entry.outcome === "failed")
    return tab([cell(entry.node), "failed", "-", errorText(entry.error)]);
  return tab([
    cell(entry.node),
    entry.outcome,
    entry.tampered ? `${entry.standing} (pin tampered)` : entry.standing,
    cell(previewDetail(entry)),
  ]);
};

const heldReason = (
  reason: "conflict" | "fleet_held" | "preview_failed",
): string => {
  switch (reason) {
    case "conflict":
      return "a local edit is in the way; nothing was sent";
    case "fleet_held":
      return "another Node is not ready; nothing was sent";
    case "preview_failed":
      return "this Node gave no proof; nothing was sent";
  }
};

const CONFIRM_TABLE = {
  empty: "No Node was asked.",
  headers: ["NODE", "OUTCOME", "DETAIL"],
} as const;

const heldText = (
  entry: Extract<SkillsSyncNodeConfirm<ProtocolError>, { outcome: "held" }>,
): string => {
  const reason = `${entry.reason}: ${heldReason(entry.reason)}`;
  return entry.reason === "preview_failed"
    ? `${reason} (${errorText(entry.error)})`
    : reason;
};

const confirmRow = (entry: SkillsSyncNodeConfirm<ProtocolError>): string => {
  if (entry.outcome === "failed")
    return tab([cell(entry.node), "failed", errorText(entry.error)]);
  if (entry.outcome === "held")
    return tab([cell(entry.node), "held", heldText(entry)]);
  const { node, receipt } = entry;
  return tab([
    cell(node),
    "applied",
    `receipt ${receipt.receiptId}, revision ${receipt.revision}${receipt.replayed ? ", replayed" : ""}`,
  ]);
};

/** Where a person runs the leaf again: the Nodes named, this set file, and the Workspace. */
type Next = Identity & { readonly setFile?: string };

const again = (next: Next, nodes: readonly string[], tail: string): string =>
  [
    "maia skills sync",
    next.kind,
    ...nodes.map(quote),
    `--workspace ${next.workspace}`,
    ...(next.setFile === undefined ? [] : [`--set ${quote(next.setFile)}`]),
    tail,
  ].join(" ");

type Entry =
  | SkillsSyncNodeConfirm<ProtocolError>
  | SkillsSyncNodePreview<ProtocolError>
  | SkillsSyncNodeShown<ProtocolError>;

/** Whether a Node kept the fleet from applying: with a local edit, or without an answer. */
const blockOf = (entry: Entry): "conflict" | "failed" | undefined => {
  if (entry.outcome === "conflict" || entry.outcome === "failed")
    return entry.outcome;
  if (entry.outcome !== "held") return undefined;
  if (entry.reason === "conflict") return "conflict";
  return entry.reason === "preview_failed" ? "failed" : undefined;
};

const blockedNodes = (
  entries: readonly Entry[],
  block: "conflict" | "failed",
): readonly string[] =>
  entries.flatMap((entry) => (blockOf(entry) === block ? [entry.node] : []));

/** What to do about each Node that held the fleet back. */
const blockedNext = (
  next: Next,
  entries: readonly Entry[],
): readonly string[] => {
  const conflicts = blockedNodes(entries, "conflict");
  return [
    ...(conflicts.length === 0
      ? []
      : [
          `Next: maia skills sync show ${conflicts.join(" ")} --workspace ${next.workspace}, keep or propose each local edit, then preview again.`,
        ]),
    ...blockedNodes(entries, "failed").map(
      (node) =>
        `Next: maia ${nodeFlag(node)}status, then preview again with --dry-run.`,
    ),
  ];
};

const previewNext = (
  output: SkillsSyncPreviewOutput,
  next: Next,
): readonly string[] =>
  output.ready
    ? [
        `Next: ${again(
          next,
          output.nodes.map(({ node }) => node),
          "--yes",
        )}`,
      ]
    : [
        "Nothing will be applied while a Node is not ready.",
        ...blockedNext(next, output.nodes),
      ];

const confirmNext = (
  output: SkillsSyncConfirmOutput,
  next: Next,
): readonly string[] => {
  const unknown = output.nodes.flatMap((entry) =>
    entry.outcome === "failed" && entry.error.code === "outcome_unknown"
      ? [
          `Next: maia ${nodeFlag(entry.node)}receipt show ${output.commandId}, because the outcome on ${cell(entry.node)} is unknown.`,
        ]
      : [],
  );
  const held = output.nodes.some(({ outcome }) => outcome === "held");
  return [
    ...(held ? ["Nothing was applied."] : []),
    ...unknown,
    ...blockedNext(next, output.nodes),
  ];
};

const header = (output: SkillsSyncPreviewOutput): string => {
  const first = output.nodes.find((entry) => entry.outcome !== "failed");
  const target =
    first === undefined ? "" : `: ${shortDigest(first.preview.digest)}`;
  return `Skills sync ${output.kind}, Workspace ${cell(output.workspace)}${target}\n`;
};

/** The text of one leaf's output; `setFile` is the file a person names again in the next command. */
export const formatSkillsSyncResult = (
  { result }: CliSkillsSyncResult,
  setFile?: string,
): string => {
  if (result.method === "skills.sync.show")
    return `${formatRows(result.nodes, showRow, SHOW_TABLE)}${maiaSkillsText(result.nodes)}`;
  const next: Next = {
    commandId: result.commandId,
    kind: result.kind,
    workspace: result.workspace,
    ...(setFile === undefined ? {} : { setFile }),
  };
  if (result.method === "skills.sync.preview")
    return `${header(result)}${formatRows(result.nodes, previewRow, PREVIEW_TABLE)}${previewNext(result, next).join("\n")}\n`;
  return `${formatRows(result.nodes, confirmRow, CONFIRM_TABLE)}${confirmNext(result, next).join("\n")}\n`;
};

const errorOf = (entry: Entry): ProtocolError | undefined => {
  if (entry.outcome === "failed") return entry.error;
  return entry.outcome === "held" && entry.reason === "preview_failed"
    ? entry.error
    : undefined;
};

/** The first Node that kept a fleet from applying, as the error that `--json` reports beside `ok: false`. */
export const blockerOf = (
  output: SkillsSyncOutput,
): ProtocolError | undefined => {
  const nodes: readonly Entry[] = output.nodes;
  const failure = nodes.map(errorOf).find((error) => error !== undefined);
  const conflicting = nodes.find((entry) => blockOf(entry) === "conflict");
  if (failure !== undefined || conflicting === undefined) return failure;
  return {
    code: "configuration_conflict",
    message: `Node ${conflicting.node} holds a local edit that the set would overwrite, so nothing was applied.`,
    retryable: false,
  };
};

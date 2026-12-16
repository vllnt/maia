import { createHash } from "node:crypto";

import type { Approval } from "@maiaos/protocol";
import { Schema } from "effect";

/**
 * The approval requests a host-authority Session's Codex sends: it runs with
 * full access and the Session's own approval policy, and no Maia profile
 * under it, so a person's approval takes effect. A sandboxed worker never
 * sends them; its Codex refuses escalations itself.
 */
export const CODEX_HOST_APPROVAL_METHODS = [
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
] as const;

type CodexHostApprovalMethod = (typeof CODEX_HOST_APPROVAL_METHODS)[number];

export const isCodexHostApprovalMethod = (
  method: string,
): method is CodexHostApprovalMethod =>
  (CODEX_HOST_APPROVAL_METHODS as readonly string[]).includes(method);

const decode =
  <TValue>(schema: Schema.Codec<TValue>) =>
  (value: unknown): TValue | undefined => {
    const decoded = Schema.decodeUnknownOption(schema)(value);
    return decoded._tag === "Some" ? decoded.value : undefined;
  };

const optionalText = Schema.optional(Schema.NullOr(Schema.String));

const decodeCommand = decode(
  Schema.Struct({
    command: optionalText,
    cwd: optionalText,
    itemId: Schema.String,
    reason: optionalText,
  }),
);

const decodeFileChange = decode(
  Schema.Struct({
    grantRoot: optionalText,
    itemId: Schema.String,
    reason: optionalText,
  }),
);

const decodeStartedFileChange = decode(
  Schema.Struct({
    item: Schema.Struct({
      changes: Schema.Array(
        Schema.Struct({
          diff: Schema.optional(Schema.String),
          kind: Schema.Struct({ type: Schema.String }),
          path: Schema.String,
        }),
      ),
      id: Schema.String,
      type: Schema.Literal("fileChange"),
    }),
  }),
);

type FileChanges = NonNullable<
  ReturnType<typeof decodeStartedFileChange>
>["item"]["changes"];

/**
 * Codex sends an added or deleted file's whole content and an update as a
 * unified diff, so each counts its lines its own way.
 */
const lineCounts = (kind: string, diff: string | undefined): string => {
  const lines = (diff ?? "").split("\n").filter((line) => line.length > 0);
  if (kind === "add") return `+${String(lines.length)} -0`;
  if (kind === "delete") return `+0 -${String(lines.length)}`;
  const counted = (sign: "+" | "-") =>
    lines.filter(
      (line) => line.startsWith(sign) && !line.startsWith(sign.repeat(3)),
    ).length;
  return `+${String(counted("+"))} -${String(counted("-"))}`;
};

/**
 * The patch a person approves: each file with its change and line counts,
 * then a digest of every diff, so an approval binds the exact patch.
 */
const patchSummary = (changes: FileChanges): string =>
  [
    ...changes.map(
      (change) =>
        `${change.kind.type} ${change.path} (${lineCounts(change.kind.type, change.diff)})`,
    ),
    `patch sha256:${createHash("sha256")
      .update(
        JSON.stringify(
          changes.map((change) => [
            change.kind.type,
            change.path,
            change.diff ?? "",
          ]),
        ),
      )
      .digest("hex")}`,
  ].join("\n");

const present = (value: null | string | undefined): string | undefined =>
  value === undefined || value === null || value.length === 0
    ? undefined
    : value;

/** The patches a turn's items announced, by item id, for their approvals. */
export class CodexFileChanges {
  readonly #changes = new Map<string, FileChanges>();

  clear(): void {
    this.#changes.clear();
  }

  get(itemId: string): FileChanges | undefined {
    return this.#changes.get(itemId);
  }

  observe(method: string, parameters: unknown): void {
    if (method !== "item/started" && method !== "item/completed") return;
    const started = decodeStartedFileChange(parameters);
    if (started !== undefined)
      this.#changes.set(started.item.id, started.item.changes);
  }
}

type AskBase = Pick<
  Approval,
  "executor" | "sessionId" | "turnId" | "workspaceId"
>;

/** The worker ask this module fills, from the protocol, outside the harness's type cycle. */
type HostApprovalAsk = AskBase &
  Pick<Approval, "forSessionOffered" | "kind" | "reason" | "summary"> & {
    /** What a Project's tool rules match: the command, or the written paths. */
    readonly subject:
      | { readonly command: string; readonly kind: "command" }
      | { readonly kind: "file_change"; readonly paths: readonly string[] };
  };

const commandAsk = (
  parameters: unknown,
  base: AskBase,
): HostApprovalAsk | undefined => {
  const request = decodeCommand(parameters);
  const command = present(request?.command);
  if (request === undefined || command === undefined) return;
  const cwd = present(request.cwd);
  const reason = present(request.reason);
  return {
    ...base,
    forSessionOffered: false,
    kind: "command",
    ...(reason === undefined ? {} : { reason }),
    subject: { command, kind: "command" },
    summary: cwd === undefined ? command : `${command}\n(in ${cwd})`,
  };
};

const fileChangeAsk = (
  parameters: unknown,
  base: AskBase,
  files: CodexFileChanges,
): HostApprovalAsk | undefined => {
  const request = decodeFileChange(parameters);
  if (request === undefined) return;
  const changes = files.get(request.itemId);
  // Nobody can approve a patch Maia never saw, because nobody can read it.
  if (changes === undefined || changes.length === 0) return;
  const grantRoot = present(request.grantRoot);
  const reason = present(request.reason);
  return {
    ...base,
    forSessionOffered: false,
    kind: "file_change",
    ...(reason === undefined ? {} : { reason }),
    subject: {
      kind: "file_change",
      paths: [
        ...changes.map(({ path }) => path),
        ...(grantRoot === undefined ? [] : [grantRoot]),
      ],
    },
    summary:
      grantRoot === undefined
        ? patchSummary(changes)
        : `${patchSummary(changes)}\nwrite access to ${grantRoot}`,
  };
};

/** What Maia asks a person for one host approval request, or nothing to decline it. */
export const codexHostApprovalAsk = (
  method: CodexHostApprovalMethod,
  parameters: unknown,
  context: { readonly base: AskBase; readonly files: CodexFileChanges },
): HostApprovalAsk | undefined =>
  method === "item/commandExecution/requestApproval"
    ? commandAsk(parameters, context.base)
    : fileChangeAsk(parameters, context.base, context.files);

/**
 * The app-server answer for a person's decision; a denial or anything unknown
 * declines. A host-authority Session is never offered "for this Session"
 * (D-418), so an approval covers this one request.
 */
export const codexHostApprovalResult = (outcome?: {
  readonly decision: string;
}): { readonly decision: "accept" | "decline" } => ({
  decision: outcome?.decision === "approve" ? "accept" : "decline",
});

import { createHash } from "node:crypto";

import { Schema } from "effect";

import type {
  WorkerApprovalAsk,
  WorkerApprovalOutcome,
} from "../../conversation/index.js";

/** The app-server requests Maia holds for a person; it declines any other. */
export const CODEX_APPROVAL_METHODS = [
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/tool/requestUserInput",
] as const;
type CodexApprovalMethod = (typeof CODEX_APPROVAL_METHODS)[number];

export const isCodexApprovalMethod = (
  method: string,
): method is CodexApprovalMethod =>
  (CODEX_APPROVAL_METHODS as readonly string[]).includes(method);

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
const decodeQuestions = decode(
  Schema.Struct({
    questions: Schema.Array(
      Schema.Struct({
        header: Schema.String,
        id: Schema.String,
        isSecret: Schema.optional(Schema.Boolean),
        options: Schema.optional(
          Schema.NullOr(Schema.Array(Schema.Struct({ label: Schema.String }))),
        ),
        question: Schema.String,
      }),
    ),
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

  observe(method: string, parameters: unknown): void {
    if (method !== "item/started" && method !== "item/completed") return;
    const started = decodeStartedFileChange(parameters);
    if (started !== undefined)
      this.#changes.set(started.item.id, started.item.changes);
  }

  get(itemId: string): FileChanges | undefined {
    return this.#changes.get(itemId);
  }
}

type AskBase = Pick<
  WorkerApprovalAsk,
  "executor" | "sessionId" | "turnId" | "workspaceId"
>;

const commandAsk = (
  parameters: unknown,
  base: AskBase,
): undefined | WorkerApprovalAsk => {
  const request = decodeCommand(parameters);
  const command = present(request?.command);
  if (request === undefined || command === undefined) return;
  const cwd = present(request.cwd);
  const reason = present(request.reason);
  return {
    ...base,
    forSessionOffered: true,
    kind: "command",
    ...(reason === undefined ? {} : { reason }),
    summary: cwd === undefined ? command : `${command}\n(in ${cwd})`,
  };
};

const fileChangeAsk = (
  parameters: unknown,
  base: AskBase,
  files: CodexFileChanges,
): undefined | WorkerApprovalAsk => {
  const request = decodeFileChange(parameters);
  if (request === undefined) return;
  const changes = files.get(request.itemId);
  // Nobody can approve a patch Maia never saw, because nobody can read it.
  if (changes === undefined || changes.length === 0) return;
  const grantRoot = present(request.grantRoot);
  const reason = present(request.reason);
  return {
    ...base,
    forSessionOffered: true,
    kind: "file_change",
    ...(reason === undefined ? {} : { reason }),
    summary:
      grantRoot === undefined
        ? patchSummary(changes)
        : `${patchSummary(changes)}\nwrite access to ${grantRoot}`,
  };
};

/** One plain question; Maia declines a secret question or two at once. */
const questionAsk = (
  parameters: unknown,
  base: AskBase,
): undefined | WorkerApprovalAsk => {
  const questions = decodeQuestions(parameters)?.questions;
  const question = questions?.[0];
  if (
    questions?.length !== 1 ||
    question === undefined ||
    question.isSecret === true
  )
    return;
  const options = (question.options ?? []).map((option, index) => ({
    label: option.label,
    optionId: `option_${String(index + 1)}`,
  }));
  return {
    ...base,
    forSessionOffered: false,
    kind: "question",
    ...(options.length >= 2 && options.length <= 8 ? { options } : {}),
    summary: `${question.header}\n${question.question}`,
  };
};

/** What Maia asks a person for one app-server request, or nothing to decline it. */
export const codexApprovalAsk = (
  method: CodexApprovalMethod,
  parameters: unknown,
  context: { readonly base: AskBase; readonly files: CodexFileChanges },
): undefined | WorkerApprovalAsk => {
  if (method === "item/commandExecution/requestApproval")
    return commandAsk(parameters, context.base);
  if (method === "item/fileChange/requestApproval")
    return fileChangeAsk(parameters, context.base, context.files);
  return questionAsk(parameters, context.base);
};

const questionId = (parameters: unknown): string | undefined =>
  decodeQuestions(parameters)?.questions[0]?.id;

/** The app-server answer for a person's decision; a denial or anything unknown declines. */
export const codexApprovalResult = (
  method: CodexApprovalMethod,
  parameters: unknown,
  outcome?: WorkerApprovalOutcome,
): unknown => {
  if (method === "item/tool/requestUserInput") {
    const id = questionId(parameters);
    return outcome?.decision === "answer" && id !== undefined
      ? { answers: { [id]: { answers: [outcome.answer] } } }
      : { answers: {} };
  }
  if (outcome?.decision !== "approve") return { decision: "decline" };
  return { decision: outcome.forSession ? "acceptForSession" : "accept" };
};

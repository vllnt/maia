import {
  type AgentChange,
  type AgentRecord,
  type AgentsChangePreviewResult,
  type AgentSpec,
  EXECUTOR_IDS,
  sessionEffortLevels,
  VENDOR_EXECUTOR_IDS,
} from "@maiaos/sdk";

/** The harness of an Agent spec: a vendor CLI, or one of Maia's own runtimes. */
export type Harness = AgentSpec["harness"];

/** The harnesses a spec may name, as the Node spells them. */
export const HARNESSES: readonly Harness[] = [
  ...VENDOR_EXECUTOR_IDS,
  EXECUTOR_IDS.maiaAgent,
  EXECUTOR_IDS.pi,
];

/** The longest instruction the protocol accepts, in UTF-8 bytes. */
export const MAX_INSTRUCTION_BYTES = 16_384;

/** The longest name the protocol accepts, by string length. */
const MAX_NAME_LENGTH = 128;

/** The characters a display name may not hold: terminal and line controls. */
const NAME_CONTROLS = /[\p{Cc}\p{Zl}\p{Zp}]/u;

/** What the form holds: the persona fields of an Agent spec. */
export type PersonaForm = {
  readonly harness: Harness;
  readonly instruction: string;
  readonly name: string;
};

/** A field that can fail a check. */
export type FieldName = keyof PersonaForm;

/** The words for each field that failed, by field. */
export type FieldErrors = Readonly<Partial<Record<FieldName, string>>>;

/** What a person changes: a new Agent in a Project, or the persona of an existing Agent. */
export type PersonaTarget =
  | { readonly agent: AgentRecord; readonly kind: "revise" }
  | { readonly kind: "create"; readonly projectId: string };

/** The change for the Node to preview, or the reasons the form is not ready. */
export type DraftResult =
  | { readonly change: AgentChange; readonly ok: true }
  | { readonly errors: FieldErrors; readonly ok: false };

/** One field of a previewed change: its new value and, when an Agent exists, the value it has now. */
export type ChangeRow = {
  readonly changed: boolean;
  readonly current?: string;
  readonly label: string;
  readonly next: string;
};

/** A form with nothing typed yet. */
export const emptyPersona = (): PersonaForm => ({
  harness: EXECUTOR_IDS.claudeCode,
  instruction: "",
  name: "",
});

/** The form of an existing Agent's spec. */
export const personaOf = ({
  harness,
  instruction,
  name,
}: AgentSpec): PersonaForm => ({ harness, instruction, name });

/** The size of a text as the protocol counts an instruction. */
export const instructionBytes = (text: string): number =>
  new TextEncoder().encode(text).byteLength;

const nameError = (name: string): string | undefined => {
  if (name === "") return "Enter a name.";
  if (name.length > MAX_NAME_LENGTH)
    return `Use at most ${String(MAX_NAME_LENGTH)} characters.`;
  return NAME_CONTROLS.test(name)
    ? "Remove line breaks and control characters."
    : undefined;
};

const instructionError = (instruction: string): string | undefined => {
  if (instruction.trim() === "") return "Enter an instruction.";
  if (instruction.includes("\0")) return "Remove NUL characters.";
  const bytes = instructionBytes(instruction);
  return bytes > MAX_INSTRUCTION_BYTES
    ? `Use at most ${String(MAX_INSTRUCTION_BYTES)} bytes. This one is ${String(bytes)}.`
    : undefined;
};

/** An effort the Agent keeps must be one the new harness documents. */
const harnessError = (
  harness: Harness,
  kept: AgentSpec | undefined,
): string | undefined =>
  kept?.effort !== undefined &&
  !sessionEffortLevels(harness).includes(kept.effort)
    ? `This Agent's ${kept.effort} effort does not fit ${harness}. Choose a harness that supports it.`
    : undefined;

type Check = readonly [field: FieldName, error: string | undefined];

const hasError = (check: Check): check is readonly [FieldName, string] =>
  check[1] !== undefined;

const checksOf = (
  form: PersonaForm,
  kept: AgentSpec | undefined,
): readonly Check[] => [
  ["name", nameError(form.name)],
  ["instruction", instructionError(form.instruction)],
  ["harness", harnessError(form.harness, kept)],
];

const changeOf = (target: PersonaTarget, spec: AgentSpec): AgentChange =>
  target.kind === "create"
    ? { kind: "create", projectId: target.projectId, spec }
    : {
        agentId: target.agent.id,
        expectedRevision: target.agent.revision,
        kind: "revise",
        spec,
      };

/**
 * Turns the form into the change the Node previews, or names each field that
 * fails. These hints spare a round trip; the Node checks every field again and
 * stays the authority. A revision keeps what the form does not edit (the
 * Connection, model, effort, home Session and manager), so a save never drops
 * it, and names `actorId` as accountable, as the Node requires.
 */
export const validatePersona = (
  input: PersonaForm,
  context: { readonly actorId: string; readonly target: PersonaTarget },
): DraftResult => {
  const { actorId, target } = context;
  const kept = target.kind === "revise" ? target.agent.spec : undefined;
  const form = { ...input, name: input.name.trim() };
  const errors: FieldErrors = Object.fromEntries(
    checksOf(form, kept).filter(hasError),
  );
  if (Object.keys(errors).length > 0) return { errors, ok: false };
  const spec: AgentSpec = {
    ...kept,
    accountableActorId: actorId,
    harness: form.harness,
    instruction: form.instruction,
    name: form.name,
    placement: "local",
  };
  return { change: changeOf(target, spec), ok: true };
};

const FIELDS: readonly (readonly [string, (spec: AgentSpec) => string])[] = [
  ["Name", ({ name }) => name],
  ["Harness", ({ harness }) => harness],
  ["Instruction", ({ instruction }) => instruction],
  ["Accountable", ({ accountableActorId }) => accountableActorId],
];

/**
 * The fields of a preview as the Node returned it: the new value of each and,
 * for a revision, the value it has now. A disable changes no field.
 */
export const changeRows = ({
  change,
  current,
}: AgentsChangePreviewResult): readonly ChangeRow[] => {
  if (change.kind === "disable") return [];
  return FIELDS.map(([label, read]) => {
    const next = read(change.spec);
    if (current === undefined) return { changed: true, label, next };
    const before = read(current.spec);
    return { changed: before !== next, current: before, label, next };
  });
};

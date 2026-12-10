import type { ProjectPageBlock } from "@maiaos/protocol";

import type { OperatorProfilePage } from "../project-page/index.js";

/** The scope a layer's Page stands for. */
export type ProfileScope = "person" | "project" | "workspace";

/** One honored, well-formed rule row. */
export type ProfileRule = {
  readonly id: string;
  readonly mode: "lock" | "prefer";
  readonly pin: boolean;
  readonly rule: string;
  readonly slot: string;
  readonly state: "active" | "paused" | "revoked";
  readonly value?: string;
};

/** What one scope's Page contributes; `inherit` decides what broader scopes add besides `policy.*`. */
export type ProfileLayer = {
  readonly inherit: "full" | "none" | "scoped-exclude";
  readonly rules: readonly ProfileRule[];
  readonly scope: ProfileScope;
  /** Rows refused: malformed, an invalid lock, a duplicated id, or in a block no person wrote. */
  readonly skipped: number;
};

type StoredBlock = OperatorProfilePage["blocks"][number];
type Table = Extract<ProjectPageBlock, { readonly type: "table" }>["body"];

const RULES_BLOCK = /^blk_profile_rules(?:_([2-8]))?$/u;
const ID = /^r-[a-z0-9-]{1,30}$/u;
const SLOT =
  /^(?:workflow|style|review|autonomy|knowledge|policy)\.[a-z0-9-]{1,32}(?:\.[a-z0-9-]{1,32})?$/u;
const VALUE = /^(?:[a-z0-9][a-z0-9.+-]{0,63})?$/u;
const RULE = /^(?=.*[^\p{Cc}\s])[^\r\n]{1,512}$/u;

/**
 * A block counts when a person keeps it and a person, acting without a
 * Session or an Agent, wrote it last. The Node set that writer from the
 * credential, so neither a Session nor a bot can author or spoof a rule.
 */
export const isHonored = ({ block, writer }: StoredBlock): boolean =>
  block.keeper.startsWith("person:") &&
  writer?.principal.kind === "person" &&
  writer.sessionId === undefined &&
  writer.agent === undefined;

/** The cell's value when `allowed` names it, the first allowed value for an empty cell. */
const oneOf = <T extends string>(allowed: readonly [T, ...T[]], cell = "") =>
  cell === "" ? allowed[0] : allowed.find((item) => item === cell);

/** One row as a rule, or nothing when a cell breaks the grammar or it locks outside a Workspace `policy.*` slot. */
const ruleOf =
  (scope: ProfileScope) =>
  (cell: (key: string) => string): ProfileRule | undefined => {
    const [id, slot, value, rule] = ["id", "slot", "value", "rule"].map(cell);
    const mode = oneOf(["prefer", "lock"], cell("mode"));
    const pin = oneOf(["no", "yes"], cell("pin"));
    const state = oneOf(["active", "paused", "revoked"], cell("state"));
    if (id === undefined || slot === undefined || rule === undefined) return;
    const valid = ID.test(id) && SLOT.test(slot) && RULE.test(rule);
    if (!valid || !VALUE.test(value ?? "")) return;
    if (mode === undefined || pin === undefined || state === undefined) return;
    const lockable = scope === "workspace" && slot.startsWith("policy.");
    if (mode === "lock" && !lockable) return;
    const optional = value ? { value } : {};
    return { id, mode, pin: pin === "yes", rule, slot, state, ...optional };
  };

const rowsOf = (table: Table) =>
  table.rows.map((row) => (key: string) => {
    const cell = row[table.columns.findIndex((column) => column.key === key)];
    return typeof cell === "string" ? cell.trim() : "";
  });

/** Every row of the allow-listed rules blocks in fixed order; `undefined` marks a refused row. */
const candidatesOf = (blocks: readonly StoredBlock[], scope: ProfileScope) =>
  blocks
    .map(({ block }) => ({ block, match: RULES_BLOCK.exec(block.id) }))
    .flatMap(({ block, match }) =>
      match === null ? [] : [{ block, order: Number(match[1] ?? "1") }],
    )
    .toSorted((left, right) => left.order - right.order)
    .flatMap(({ block }) =>
      block.type === "table"
        ? rowsOf(block.body).map(ruleOf(scope))
        : [undefined],
    );

/** The settings `inherit`; an unknown value or a settings block no person wrote fails closed to `none`. */
const inheritOf = (blocks: readonly StoredBlock[]): ProfileLayer["inherit"] => {
  const found = blocks.find(({ block }) => block.id === "blk_profile_settings");
  if (found === undefined) return "full";
  if (!isHonored(found) || found.block.type !== "kv") return "none";
  const item = found.block.body.items.find(({ key }) => key === "inherit");
  return (
    oneOf(["full", "scoped-exclude", "none"], item?.value.trim()) ?? "none"
  );
};

/**
 * Reads one scope's Page into a layer. Honored blocks alone count, and a rule
 * id that repeats on the Page drops every row that carries it, so no
 * duplicate overwrites another unseen.
 */
export const profileLayerOf = (
  page: OperatorProfilePage,
  scope: ProfileScope,
): ProfileLayer => {
  const all = candidatesOf(page.blocks, scope).length;
  const parsed = candidatesOf(page.blocks.filter(isHonored), scope).filter(
    (rule) => rule !== undefined,
  );
  const ids = parsed.map(({ id }) => id);
  const rules = parsed.filter(
    (r) => ids.indexOf(r.id) === ids.lastIndexOf(r.id),
  );
  const inherit = inheritOf(page.blocks);
  return { inherit, rules, scope, skipped: all - rules.length };
};

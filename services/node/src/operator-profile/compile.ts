import type { ProfileLayer, ProfileRule, ProfileScope } from "./rules.js";

/** A rule that won its slot, with the scope it came from. */
export type ProfileWinner = ProfileRule & { readonly scope: ProfileScope };

/** The effective profile: at most one winner per slot, the slots that failed closed, and the rows refused. */
export type CompiledProfile = {
  readonly conflicts: readonly string[];
  readonly skipped: number;
  readonly winners: readonly ProfileWinner[];
};

const SPECIFICITY = { person: 2, project: 0, workspace: 1 } as const;
const isPolicy = (slot: string) => slot.startsWith("policy.");

/** One slot's winner, or `conflict` when the layer that decides it holds two rules. */
const resolveSlot = (
  slot: string,
  perLayer: readonly (readonly ProfileWinner[])[],
): "conflict" | ProfileWinner | undefined => {
  if (isPolicy(slot) && perLayer.some((rules) => rules.length > 1))
    return "conflict";
  const locked = perLayer.flat().find(({ mode }) => mode === "lock");
  const decider = perLayer.find((rules) => rules.length > 0) ?? [];
  if (locked !== undefined || decider.length < 2) return locked ?? decider[0];
  return "conflict";
};

const winnerOrder = (left: ProfileWinner, right: ProfileWinner): number =>
  Number(right.pin) - Number(left.pin) ||
  Number(isPolicy(right.slot)) - Number(isPolicy(left.slot)) ||
  SPECIFICITY[left.scope] - SPECIFICITY[right.scope] ||
  left.id.localeCompare(right.id, "en");

/** Each layer's active rules, most specific first; below a layer with `inherit = none`, `policy.*` rules alone. */
const activeRules = (layers: readonly ProfileLayer[]) => {
  const ordered = layers.toSorted(
    (left, right) => SPECIFICITY[left.scope] - SPECIFICITY[right.scope],
  );
  return ordered.map((layer, at) => {
    const isolated = ordered.slice(0, at).some((l) => l.inherit === "none");
    return layer.rules
      .filter((r) => r.state === "active" && (!isolated || isPolicy(r.slot)))
      .map((rule) => ({ ...rule, scope: layer.scope }));
  });
};

/**
 * Compiles layers into one rule per slot (I-2). The most specific layer that
 * holds a slot decides it, except a Workspace `policy.*` lock, which wins
 * over every layer. When the deciding layer, or for `policy.*` any layer,
 * holds two active rules on a slot, the whole slot fails closed: no winner
 * and no fallback to a broader layer.
 */
export const compileProfile = (
  layers: readonly ProfileLayer[],
): CompiledProfile => {
  const perLayer = activeRules(layers);
  const slots = [...new Set(perLayer.flat().map(({ slot }) => slot))];
  const resolved = slots.toSorted().map((slot) => ({
    outcome: resolveSlot(
      slot,
      perLayer.map((rules) => rules.filter((rule) => rule.slot === slot)),
    ),
    slot,
  }));
  return {
    conflicts: resolved.flatMap(({ outcome, slot }) =>
      outcome === "conflict" ? [slot] : [],
    ),
    skipped: layers.reduce((sum, layer) => sum + layer.skipped, 0),
    winners: resolved
      .flatMap(({ outcome }) =>
        outcome === undefined || outcome === "conflict" ? [] : [outcome],
      )
      .toSorted(winnerOrder),
  };
};

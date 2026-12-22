import { GONE_REASON, type PlanItem } from "./plan/index.js";
import { type MigrationPlan, PLAN_CLASSES } from "./plan/index.js";

type ClassName = (typeof PLAN_CLASSES)[number];

/**
 * Where one item of the file stands on the Node. `matches`: the Node holds
 * the item as the file says. `drift`: the Node holds a record an earlier
 * apply made, and it no longer holds what the file says. `missing`: the Node
 * holds no record of the item, or no longer lists the one an apply made.
 * `unmatched`: the Node holds a record the plan cannot tell apart from the
 * item, or did not list everything; the reason says which.
 * `skipped`: the plan leaves the item out, with the reason; no apply imports
 * it, so verify counts no gap. `paused` marks a routine the Node holds
 * paused: an import creates each routine paused, and a paused routine counts
 * no gap.
 */
export type VerifiedItem = {
  readonly class: ClassName;
  readonly contentHash: string;
  readonly id?: string;
  readonly paused?: true;
  readonly reason?: string;
  readonly sourceId: string;
  readonly status: "drift" | "matches" | "missing" | "skipped" | "unmatched";
};

type Counts = Readonly<Record<VerifiedItem["status"], number>>;

/** What `maia migrate verify` reports: counts per class, then every item. */
export type MigrationVerify = {
  readonly classes: Readonly<Record<ClassName, Counts>>;
  readonly digest: string;
  readonly fileHash: string;
  readonly gaps: number;
  readonly items: readonly VerifiedItem[];
  readonly node: MigrationPlan["node"];
};

const statusOf = (item: PlanItem): VerifiedItem["status"] => {
  if (item.action === "exists")
    return item.drift === true ? "drift" : "matches";
  if (item.action === "create" || item.action === "refuse") return "missing";
  if (item.unmatched === true) return "unmatched";
  return item.reason === GONE_REASON ? "missing" : "skipped";
};

const verifiedOf = (kind: ClassName, item: PlanItem): VerifiedItem => ({
  class: kind,
  contentHash: item.contentHash,
  ...(item.action === "exists" ? { id: item.id } : {}),
  ...(item.action === "exists" && item.paused === true ? { paused: true } : {}),
  ...(item.action === "skip" ? { reason: item.reason } : {}),
  ...(item.action === "refuse"
    ? { reason: `${item.code}: ${item.reason}` }
    : {}),
  sourceId: item.sourceId,
  status: statusOf(item),
});

const countsOf = (items: readonly VerifiedItem[]): Counts => ({
  drift: items.filter(({ status }) => status === "drift").length,
  matches: items.filter(({ status }) => status === "matches").length,
  missing: items.filter(({ status }) => status === "missing").length,
  skipped: items.filter(({ status }) => status === "skipped").length,
  unmatched: items.filter(({ status }) => status === "unmatched").length,
});

/** A gap: an item the Node should hold as the file says, and does not. */
export const isGap = ({ status }: VerifiedItem): boolean =>
  status === "drift" || status === "missing" || status === "unmatched";

/**
 * Compares a migration file with what the Node holds, from a plan: every
 * read the plan sends, and nothing else.
 */
export const verifyPlan = (plan: MigrationPlan): MigrationVerify => {
  const items = PLAN_CLASSES.flatMap((kind) =>
    plan.classes[kind].items.map((item) => verifiedOf(kind, item)),
  );
  return {
    classes: Object.fromEntries(
      PLAN_CLASSES.map((kind) => [
        kind,
        countsOf(items.filter((item) => item.class === kind)),
      ]),
    ) as Record<ClassName, Counts>,
    digest: plan.digest,
    fileHash: plan.fileHash,
    gaps: items.filter(isGap).length,
    items,
    node: plan.node,
  };
};

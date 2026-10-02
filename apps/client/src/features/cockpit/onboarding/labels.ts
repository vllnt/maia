import type {
  Adoption,
  DiscoveredRow,
  ProposedProject,
  Registration,
  VendorSignIn,
} from "@maiaos/client-core/cockpit";

type Tone = "danger" | "neutral" | "positive" | "warning";

export const signInLabel: Record<
  VendorSignIn,
  { readonly text: string; readonly tone: Tone }
> = {
  ["none"]: { text: "No account", tone: "neutral" },
  ["signed-in"]: { text: "Signed in", tone: "positive" },
  ["signed-out"]: { text: "Signed out", tone: "danger" },
  ["unchecked"]: { text: "Not checked yet", tone: "warning" },
};

export const executorLabel = (executor: DiscoveredRow["executor"]): string =>
  executor === "claude-code" ? "Claude Code" : "Codex";

export const livenessTone = (row: DiscoveredRow): Tone => {
  if (row.liveness === "live") return "warning";
  return row.liveness === "ended" ? "positive" : "neutral";
};

/** What a person can do with a discovered session, in words. */
export const adoptabilityText: Record<DiscoveredRow["adoptability"], string> = {
  ["adopted"]: "Already a Maia Session",
  ["attest"]: "Codex keeps no liveness Maia can read",
  ["live"]: "Running elsewhere; Maia leaves it alone",
  ["no-project"]: "Register its repository first",
  ["ready"]: "Ended; ready to adopt",
};

export const projectCounts = (project: ProposedProject): string =>
  [
    `${String(project.sessionCount)} sessions`,
    `${String(project.counts.live)} live`,
    `${String(project.counts.ended)} ended`,
    `${String(project.counts.unknown)} unknown`,
    `${String(project.counts.orphaned)} orphaned`,
  ].join(" · ");

export const adoptionStageText: Record<Adoption["stage"], string> = {
  ["adopted"]: "Adopted",
  ["confirming"]: "Waiting for your answer in the confirmation dialog…",
  ["declined"]: "Declined; nothing was sent",
  ["expired"]: "The preview expired; choose it again and preview",
  ["previewed"]: "Previewed; confirm to adopt",
  ["previewing"]: "Previewing…",
  ["refused"]: "Refused",
  ["unknown"]:
    "Not confirmed, or the answer was lost; confirm again to finish or reconcile",
};

/** A short, stable form of a native ID for a row. */
export const shortId = (id: string): string =>
  id.length > 12 ? `${id.slice(0, 8)}…` : id;

/** The set with `key` removed when present, or added while under `limit`. */
export const toggled = (
  set: ReadonlySet<string>,
  key: string,
  limit = Number.POSITIVE_INFINITY,
): ReadonlySet<string> => {
  const next = new Set(set);
  if (!next.delete(key) && next.size < limit) next.add(key);
  return next;
};

/** One registration's outcome, with the receipt or the Node's reason. */
export const registrationText = (item: Registration): string => {
  const why = item.error?.detail ?? item.error?.reason ?? "";
  switch (item.stage) {
    case "registered":
      return `${item.name}: registered as ${item.projectId ?? ""} (receipt ${item.receiptId ?? ""})`;
    case "sending":
      return `${item.name}: registering…`;
    case "unknown":
      return `${item.name}: the Node may have registered it; register again to finish (${why})`;
    case "failed":
      return `${item.name}: not registered (${why})`;
  }
};

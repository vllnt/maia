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
  // The Node reads an account's sign-in when it first reads its usage.
  ["unchecked"]: { text: "Sign-in not checked yet", tone: "neutral" },
};

export const executorLabel = (executor: DiscoveredRow["executor"]): string =>
  executor === "claude-code" ? "Claude Code" : "Codex";

export const livenessTone = (row: DiscoveredRow): Tone => {
  if (row.liveness === "live") return "warning";
  return row.liveness === "ended" ? "positive" : "neutral";
};

/** What a person can do with a discovered session, in words. */
export const adoptabilityText: Record<DiscoveredRow["adoptability"], string> = {
  ["adopted"]: "Imported",
  ["attest"]: "Might still be running",
  ["live"]: "Running elsewhere",
  ["no-project"]: "Add its repository first",
  ["ready"]: "Ready to import",
};

export const projectCounts = (project: ProposedProject): string =>
  [
    `${String(project.sessionCount)} ${project.sessionCount === 1 ? "Session" : "Sessions"}`,
    ...(project.counts.live === 0
      ? []
      : [`${String(project.counts.live)} running`]),
  ].join(" · ");

/** A discovered session's liveness, in words; unknown shows nothing. */
export const livenessText = (row: DiscoveredRow): string | undefined => {
  if (row.liveness === "live") return "Running";
  return row.liveness === "ended" ? "Ended" : undefined;
};

export const adoptionStageText: Record<Adoption["stage"], string> = {
  ["adopted"]: "Imported",
  ["confirming"]: "Confirming…",
  ["declined"]: "Declined",
  ["expired"]: "Expired. Select it again.",
  ["previewed"]: "Ready to import",
  ["previewing"]: "Checking…",
  ["refused"]: "Couldn’t import",
  ["unknown"]: "Not sure it went through; confirm again",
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
      return `${item.name}: added`;
    case "sending":
      return `${item.name}: adding…`;
    case "unknown":
      return `${item.name}: not sure it was added. Try again.`;
    case "failed":
      return `${item.name}: couldn’t add${why === "" ? "" : ` (${why})`}`;
  }
};

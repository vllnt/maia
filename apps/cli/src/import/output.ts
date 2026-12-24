import {
  type DiscoveredSession,
  type DiscoveryGroup,
  type DiscoverySessionsListResult,
  EXECUTOR_IDS,
  type SessionAdoptConfirmResult,
  type SessionAdoptPreviewResult,
  type SessionHistoryReadResult,
  type SessionHistorySearchResult,
} from "@maiaos/sdk";

import { cell } from "../command-line/emit/index.js";

import type { ImportedEntry, ImportPlan, ImportResult } from "./batch/index.js";

/**
 * Compact text for people and model coordinators: one line per item, tab
 * separated, control characters replaced. `--json` keeps the full result.
 */
const line = (...cells: readonly string[]) => `${cells.map(cell).join("\t")}\n`;

const nativeName = (
  session: Pick<DiscoveredSession, "executor" | "nativeId">,
) =>
  `${session.executor === EXECUTOR_IDS.claudeCode ? "claude" : "codex"}:${session.nativeId}`;

const groupLine = (group: DiscoveryGroup) =>
  line(
    group.kind,
    group.repository?.rootPath ?? group.cwd ?? "",
    `${String(group.sessionCount)} sessions`,
    group.registeredProjectId ?? "unregistered",
  );

const sessionLine = (session: DiscoveredSession) =>
  line(
    nativeName(session),
    `${session.liveness}/${session.livenessEvidence}`,
    session.observed ?? "",
    session.lastActivityAt,
    session.cwd,
    session.sources.join(","),
    session.adoptedSessionId === undefined
      ? ""
      : `adopted:${session.adoptedSessionId}`,
    session.content?.title ?? session.content?.firstPrompt ?? "",
  );

const truncatedLines = (result: DiscoverySessionsListResult) =>
  (result.truncatedSources ?? []).map((source) =>
    line(
      "truncated",
      source,
      "this page ends where the listing stopped; the next page continues from the cursor",
    ),
  );

export const formatScan = (result: DiscoverySessionsListResult): string => {
  const { bySource, excluded, orphaned, total } = result.summary;
  return [
    line(
      `${String(total)} sessions since ${result.since}`,
      `claude ${String(bySource.claude)}, codex ${String(bySource.codex)}`,
      `orphaned ${String(orphaned)}`,
    ),
    line(
      "excluded",
      `maia ${String(excluded.maiaOwned)}`,
      `workers ${String(excluded.subagent)}`,
      `outside-roots ${String(excluded.outsideRoots)}`,
    ),
    ...result.sourceErrors.map((error) =>
      line("source-error", error.source, error.code, error.message),
    ),
    ...truncatedLines(result),
    ...result.groups.map(groupLine),
    ...result.items.map(sessionLine),
    result.nextCursor === undefined
      ? ""
      : line("next", `--cursor ${result.nextCursor}`),
  ].join("");
};

/** The role, labels and title an adoption gives the Session; an unset part adds nothing. */
const managerParts = ({
  labels,
  role,
  title,
}: {
  readonly labels?: Readonly<Record<string, string>>;
  readonly role?: string;
  readonly title?: string;
}): readonly string[] => [
  ...(role === undefined ? [] : [`role ${role}`]),
  ...(labels === undefined
    ? []
    : [
        `labels ${Object.entries(labels)
          .map(([key, value]) => `${key}=${value}`)
          .join(",")}`,
      ]),
  ...(title === undefined ? [] : [`title ${title}`]),
];

/** The leaf that claims a native session: `session adopt` or `session attach`. */
export type ClaimLeaf = "adopt" | "attach";

const READ_ONLY = "read-only (another driver holds it)";

export const formatAdoptPreview =
  (leaf: ClaimLeaf) => (preview: SessionAdoptPreviewResult) =>
    [
      line(
        `${leaf} ${nativeName(preview)}`,
        `workspace ${preview.workspaceId}`,
        `${preview.workingDirectory} (${preview.workingDirectoryOrigin})`,
        `account ${preview.connectionId}`,
        `${preview.liveness}/${preview.livenessEvidence}`,
        ...(preview.writer === "external" ? [READ_ONLY] : []),
        ...(preview.hostAuthority === true
          ? ["containment none (host authority)"]
          : []),
        ...managerParts(preview),
      ),
      line(
        "confirm",
        `printf '{"previewId":"${preview.previewId}"}' | maia session ${leaf} --confirm-stdin`,
        `expires ${preview.expiresAt}`,
      ),
    ].join("");

/** A Session Maia writes resumes; one another driver holds takes no turn from Maia: detach, then attach again. */
const nextStep = ({ adoption, session }: SessionAdoptConfirmResult) =>
  adoption.writer === "external"
    ? line(READ_ONLY, `maia session detach ${session.id}`)
    : line(
        "resume",
        `maia session resume ${session.id} --expected-revision ${session.revision}`,
      );

export const formatAdoptConfirm =
  (leaf: ClaimLeaf) => (result: SessionAdoptConfirmResult) =>
    [
      line(
        leaf === "adopt" ? "adopted" : "attached",
        result.session.id,
        result.session.state,
        nativeName(result.adoption),
        result.delivery,
      ),
      nextStep(result),
    ].join("");

export const formatHistory = (result: SessionHistoryReadResult): string =>
  [
    ...result.messages.map((message) =>
      line(
        `#${String(message.index)}`,
        message.toolName === undefined
          ? message.role
          : `${message.role}:${message.toolName}`,
        `${message.text}${message.truncated ? " …" : ""}`,
      ),
    ),
    result.nextOffset === undefined
      ? ""
      : line("next", `--offset ${String(result.nextOffset)}`),
  ].join("");

/** The authority an entry would adopt with, so a person sees it before confirming. */
const adoptDetail = (
  entry: ImportedEntry | ImportPlan["entries"][number],
): readonly string[] =>
  "workspaceId" in entry
    ? [
        `workspace ${entry.workspaceId}`,
        `account ${entry.connectionId}`,
        entry.workingDirectory,
        entry.hostAuthority === true
          ? `host authority${entry.permission === undefined ? "" : ` ${entry.permission}`}`
          : "contained",
        ...managerParts(entry),
      ]
    : [];

const importLine = (
  entry: ImportedEntry | ImportPlan["entries"][number],
): string => {
  const name = `${entry.harness === EXECUTOR_IDS.claudeCode ? "claude" : "codex"}:${entry.nativeId}`;
  const detail = [
    ...adoptDetail(entry),
    "sessionId" in entry ? entry.sessionId : undefined,
    "reason" in entry ? entry.reason : undefined,
    "previewId" in entry ? `preview ${entry.previewId}` : undefined,
    "commandId" in entry && !("previewId" in entry)
      ? `command ${entry.commandId}`
      : undefined,
  ].filter((part) => part !== undefined);
  return line(`#${String(entry.index)}`, entry.outcome, name, ...detail);
};

export const formatImportPreview = (plan: ImportPlan): string =>
  [
    ...plan.entries.map(importLine),
    line(
      "confirm",
      "maia --json session import --from <file> --dry-run | maia session import --confirm-stdin",
    ),
  ].join("");

export const formatImportResult = (result: ImportResult): string =>
  result.entries.map(importLine).join("");

export const formatHistorySearch = ({
  matches,
  offset,
  total,
}: SessionHistorySearchResult): string => {
  if (total === 0) return "No matches.\n";
  const lines = matches
    .map(({ after, before, match, messageIndex, start }, index) =>
      line(
        `${String(offset + index + 1)} of ${String(total)}`,
        `${String(messageIndex)}:${String(start)}`,
        before + match + after,
      ),
    )
    .join("");
  const next = offset + matches.length;
  return next < total ? lines + `More: --offset ${String(next)}\n` : lines;
};

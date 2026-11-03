import type {
  DiscoveredSession,
  DiscoveryGroup,
  DiscoverySessionsListResult,
  SessionAdoptConfirmResult,
  SessionAdoptPreviewResult,
  SessionHistoryReadResult,
} from "@maiaos/sdk";

import { cell } from "../command-line/index.js";

/**
 * Compact text for people and model coordinators: one line per item, tab
 * separated, control characters replaced. `--json` keeps the full result.
 */
const line = (...cells: readonly string[]) => `${cells.map(cell).join("\t")}\n`;

const nativeName = (
  session: Pick<DiscoveredSession, "executor" | "nativeId">,
) =>
  `${session.executor === "claude-code" ? "claude" : "codex"}:${session.nativeId}`;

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

export const formatAdoptPreview = (preview: SessionAdoptPreviewResult) =>
  [
    line(
      `adopt ${nativeName(preview)}`,
      `workspace ${preview.workspaceId}`,
      `${preview.workingDirectory} (${preview.workingDirectoryOrigin})`,
      `account ${preview.connectionId}`,
      `${preview.liveness}/${preview.livenessEvidence}`,
      ...(preview.hostAuthority === true
        ? ["containment none (host authority)"]
        : []),
    ),
    line(
      "confirm",
      `printf '{"previewId":"${preview.previewId}"}' | maia session adopt --confirm-stdin`,
      `expires ${preview.expiresAt}`,
    ),
  ].join("");

export const formatAdoptConfirm = (result: SessionAdoptConfirmResult) =>
  [
    line(
      "adopted",
      result.session.id,
      result.session.state,
      nativeName(result.adoption),
      result.delivery,
    ),
    line(
      "resume",
      `maia session resume ${result.session.id} --expected-revision ${result.session.revision}`,
    ),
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

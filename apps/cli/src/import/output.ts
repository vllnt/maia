import type {
  DiscoveredSession,
  DiscoveryGroup,
  DiscoverySessionsListResult,
  ImportT3ConfirmResult,
  ImportT3PreviewResult,
  SessionAdoptConfirmResult,
  SessionAdoptPreviewResult,
  SessionHistoryReadResult,
  T3ImportProject,
} from "@maiaos/sdk";

/**
 * Compact text for people and model coordinators: one line per item, tab
 * separated, control characters blanked. `--json` keeps the full result.
 */
const cell = (value: string) =>
  Array.from(value, (character) => {
    const point = character.codePointAt(0) ?? 0;
    return point < 32 || (point >= 127 && point <= 159) ? " " : character;
  }).join("");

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
    session.lastActivityAt,
    session.cwd,
    session.sources.join(","),
    session.adoptedSessionId === undefined
      ? ""
      : `adopted:${session.adoptedSessionId}`,
    session.content?.title ?? session.content?.firstPrompt ?? "",
  );

export const formatScan = (result: DiscoverySessionsListResult): string => {
  const { bySource, excluded, inSeveralSources, orphaned, total } =
    result.summary;
  return [
    line(
      `${String(total)} sessions since ${result.since}`,
      `claude ${String(bySource.claude)}, codex ${String(bySource.codex)}, t3 ${String(bySource.t3)}`,
      `in several ${String(inSeveralSources)}`,
      `orphaned ${String(orphaned)}`,
    ),
    line(
      "excluded",
      `maia ${String(excluded.maiaOwned)}`,
      `workers ${String(excluded.subagent)}`,
      `t3-unverified ${String(excluded.t3Unverified)}`,
      `outside-roots ${String(excluded.outsideRoots)}`,
    ),
    ...result.sourceErrors.map((error) =>
      line("source-error", error.source, error.code, error.message),
    ),
    ...result.groups.map(groupLine),
    ...result.items.map(sessionLine),
    result.nextCursor === undefined
      ? ""
      : line("next", `--cursor ${result.nextCursor}`),
  ].join("");
};

const projectLine = (project: T3ImportProject) =>
  [
    line(
      project.action,
      project.name,
      project.rootPath,
      project.reason ?? project.existingProjectId ?? "",
      `threads ${String(project.threadCount)} (archived ${String(project.archivedThreadCount)}, pinned ${String(project.pinnedThreadCount)})`,
    ),
    ...project.scripts.map((script) =>
      line("  untrusted-script", script.name, script.command),
    ),
  ].join("");

export const formatT3Preview = (preview: ImportT3PreviewResult): string => {
  const count = (action: T3ImportProject["action"]) =>
    String(
      preview.projects.filter((project) => project.action === action).length,
    );
  return [
    line(
      `t3 import ${preview.previewId}`,
      `register ${count("register")}, existing ${count("existing")}, unavailable ${count("unavailable")}`,
      `expires ${preview.expiresAt}`,
    ),
    ...preview.projects.map(projectLine),
    preview.keybindings.present
      ? line(
          "keybindings",
          `${String(preview.keybindings.total)} (untrusted; not applied)`,
        )
      : "",
    line("apply", `maia import apply ${preview.previewId}`),
  ].join("");
};

export const formatT3Confirm = (result: ImportT3ConfirmResult): string =>
  [
    line("imported", result.delivery, result.receipt.receiptId),
    ...result.projects.map((project) =>
      line(project.outcome, project.t3ProjectId, project.projectId ?? ""),
    ),
  ].join("");

export const formatAdoptPreview = (preview: SessionAdoptPreviewResult) =>
  [
    line(
      `adopt ${nativeName(preview)}`,
      `workspace ${preview.workspaceId}`,
      `${preview.workingDirectory} (${preview.workingDirectoryOrigin})`,
      `account ${preview.connectionId}`,
      `${preview.liveness}/${preview.livenessEvidence}`,
    ),
    line(
      "confirm",
      `maia session adopt-confirm ${preview.previewId}`,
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

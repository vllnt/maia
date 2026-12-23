"use client";

import { ArrowLeft, Info, PanelRight } from "lucide-react";

import { TOUCH_TARGET } from "../../../rows";
import type { PreviewData, SettingsChange } from "../..";
import { useArchiveSession, useSessionEdits } from "../../attention";
import {
  conversationSessionOf,
  HEADER_BUTTON,
  HEADER_ICON,
  sessionIn,
  subjectOf,
} from "../../conversation";
import { OpenInEditorButton } from "../../editor";
import {
  type CentreChat,
  conversationDataOf,
  NO_PROJECT_ID,
  pathOf,
  type PreviewStore,
  type Route,
  usePreviewStore,
} from "../../frame";
import { ShellLink as Link, useReturnTo } from "../../navigation";
import { SessionGitChips } from "../../review";
import { SnoozeButton, useReadOnView } from "../../snooze";
import { ViewPlaceholder } from "../placeholders";

const ICON_LINK =
  "grid size-7 place-items-center rounded-[var(--radius-control)] text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-row-hover))]";

/** A Workspace's home with no Assistant: its Projects, each opening its manager's chat. */
export const ProjectsHome = ({
  data,
  workspaceId,
}: {
  readonly data: PreviewData;
  readonly workspaceId: string;
}) => (
  <ViewPlaceholder
    line={
      data.projects.length === 0
        ? "This Workspace has no Project yet."
        : "Open a Project to talk with its manager."
    }
    rows={data.projects.map((project) => ({
      href: pathOf({
        kind: "project",
        projectId: project.id,
        view: "home",
        workspaceId,
      }),
      id: project.id,
      title: project.name,
    }))}
    title={
      data.workspaces?.find(({ id }) => id === workspaceId)?.name ?? "Home"
    }
  />
);

/** Shows the right panel while it stays closed. */
const ShowPanel = ({
  onShow,
  session,
}: {
  readonly onShow: () => void;
  readonly session: boolean;
}) => (
  <>
    {session ? (
      <button
        aria-label="Show Session details"
        className={`${ICON_LINK} min-h-11 min-w-11 md:hidden`}
        onClick={onShow}
        type="button"
      >
        <Info aria-hidden="true" className="size-3.5" strokeWidth={1.5} />
      </button>
    ) : null}
    <button
      aria-label="Show the panel"
      className={`${ICON_LINK} ${TOUCH_TARGET}${session ? " max-md:hidden" : ""}`}
      onClick={onShow}
      title="Panel ]"
      type="button"
    >
      <PanelRight aria-hidden="true" className="size-3.5" strokeWidth={1.5} />
    </button>
  </>
);

/** The way back from a Session full page to the chat or home it opened from. */
export const BackLink = ({
  back,
}: {
  readonly back: NonNullable<CentreChat["back"]>;
}) => (
  <Link
    aria-label={`Back to ${back.label}`}
    back
    className={`${ICON_LINK} ${TOUCH_TARGET}`}
    href={pathOf(back.route)}
  >
    <ArrowLeft aria-hidden="true" className="size-3.5" strokeWidth={1.5} />
  </Link>
);

/**
 * A new Session's Project chip: every Project, each opening its own New
 * Session draft, so the person picks where the first message starts it.
 */
export const projectSwitchOf = (
  data: PreviewData,
  route: Route,
  go: (href: string) => void,
) =>
  route.kind !== "new-session" || route.projectId === NO_PROJECT_ID
    ? {}
    : {
        onTargetChange: (projectId: string) => {
          if (projectId === route.projectId) return;
          go(pathOf({ ...route, projectId }));
        },
        targets: data.projects.map(({ id, name }) => ({
          id,
          label: name,
        })),
      };

/**
 * The picker's in-place model and effort (`session.settings.set`) for the
 * Session a chat shows: a Session's page, an Agent's chat or the Project
 * chat its manager Session holds. A refusal shows the Node's words.
 */
export const useSettingsOf = (chat: CentreChat | undefined, route: Route) => {
  const edits = useSessionEdits();
  const { data } = usePreviewStore();
  if (chat === undefined || edits === undefined || route.kind === "settings")
    return {};
  const conversation = conversationDataOf(data);
  const sessionId = conversationSessionOf(conversation, chat.show);
  if (sessionId === undefined) return {};
  const title = subjectOf(conversation, chat.show)?.title ?? "";
  return {
    onSettings: (change: SettingsChange, onSettled: () => void) => {
      edits.settings({ id: sessionId, title }, change, onSettled);
    },
  };
};

/**
 * Archive, Snooze and Rename in a Session's header: Archive
 * (`session.archive`, with Undo) goes back where the Session came from;
 * Snooze and Rename (`session.rename`) keep the page. A Session on screen
 * reads as read. A refusal shows the Node's words. Nothing for any other
 * conversation.
 */
export const useSessionHeader = (
  chat: CentreChat | undefined,
  route: Route,
) => {
  const returnTo = useReturnTo();
  const archive = useArchiveSession();
  const edits = useSessionEdits();
  const { data } = usePreviewStore();
  useReadOnView(
    chat?.show.kind === "session"
      ? sessionIn(data, chat.show.sessionId)
      : undefined,
  );
  if (chat?.show.kind !== "session" || route.kind === "settings") return {};
  const { sessionId } = chat.show;
  const title = subjectOf(conversationDataOf(data), chat.show)?.title ?? "";
  const snoozedUntil = sessionIn(data, sessionId)?.snoozedUntil;
  const back = chat.back?.route ?? {
    kind: "workspace" as const,
    workspaceId: route.workspaceId,
  };
  return {
    headerSessionActions: (
      <SnoozeButton
        className={HEADER_BUTTON}
        iconClassName={HEADER_ICON}
        session={{
          id: sessionId,
          title,
          ...(snoozedUntil === undefined ? {} : { snoozedUntil }),
        }}
      />
    ),
    ...(archive === undefined
      ? {}
      : {
          onArchive: () => {
            archive({ id: sessionId, title });
            returnTo(pathOf(back));
          },
        }),
    ...(edits === undefined
      ? {}
      : {
          onRename: (next: string, onFailed: () => void) => {
            edits.rename({ id: sessionId, title }, next, onFailed);
          },
        }),
  };
};

/** The header's Git chips and panel opener, with the Session sheet on phones. */
export const headerEndOf = (
  chat: CentreChat,
  {
    panelOpen,
    togglePanel: onShow,
  }: Pick<PreviewStore, "panelOpen" | "togglePanel">,
) => (
  <>
    {chat.show.kind === "session" ? (
      <>
        <SessionGitChips sessionId={chat.show.sessionId} />
        <OpenInEditorButton
          key={chat.show.sessionId}
          sessionId={chat.show.sessionId}
        />
      </>
    ) : null}
    {panelOpen ? null : (
      <ShowPanel onShow={onShow} session={chat.show.kind === "session"} />
    )}
  </>
);

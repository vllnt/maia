"use client";

import { useState } from "react";

import { ArrowLeft, Info, PanelRight, X } from "lucide-react";

import { TOUCH_TARGET } from "../../../rows";
import type {
  ForkPoint,
  PreviewData,
  SettingsChange,
  SwitchTarget,
} from "../..";
import { AwayRecap, useArchiveSession, useSessionEdits } from "../../attention";
import {
  ForkDialog,
  useChatTools,
  useHarnessCommands,
  useSessionFiles,
} from "../../chat-tools";
import {
  commandSessionOf,
  Conversation,
  type ConversationProps,
  conversationSessionOf,
  type GoalDraft,
  HEADER_BUTTON,
  HEADER_ICON,
  sessionIn,
  subjectOf,
  useSessionChips,
} from "../../conversation";
import { useDock } from "../../dock";
import { OpenInEditorButton } from "../../editor";
import {
  type CentreChat,
  centreChatOf,
  type ControlPort,
  conversationDataOf,
  draftRouteOf,
  NO_PROJECT_ID,
  pathOf,
  type PreviewStore,
  type Route,
  sessionRouteOf,
  type StartedSession,
  usePreviewStore,
  useShellSource,
} from "../../frame";
import { ShellLink as Link, useNavigate, useReturnTo } from "../../navigation";
import { SessionGitChips } from "../../review";
import { SnoozeButton, useReadOnView } from "../../snooze";
import { useChatCommands } from "../placeholders";
import { ViewPlaceholder } from "../placeholders";

import { NotFoundPanel } from "./states";

const ICON_LINK =
  "grid size-7 place-items-center rounded-[var(--radius-control)] text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-row-hover))]";

/** A Workspace's home with no Assistant: its Projects, each opening its manager's chat. */
const ProjectsHome = ({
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

/**
 * A Session chat's Node tools: its changed files link to the Changes pane
 * at the file, Fork on the newest reply opens the fork's confirmation,
 * "New Session with…" in the picker opens the switch's, and its executor's
 * commands join the composer's menu. A Project's or an Agent's chat gets
 * none of them, nor does a Session without an executor (`commandSessionOf`).
 */
const useSessionTools = (sessionId?: string) => {
  const tools = useChatTools();
  const { data } = usePreviewStore();
  const files = useSessionFiles(sessionId);
  const harness = useHarnessCommands(
    commandSessionOf(conversationDataOf(data), sessionId),
  );
  const { openAt } = useDock();
  return {
    ...(harness === undefined ? {} : { harness }),
    ...(files === undefined
      ? {}
      : {
          files,
          onOpenFile: (path: string, line?: number) => {
            openAt("changes", {
              path,
              ...(line === undefined ? {} : { line }),
            });
          },
        }),
    ...(tools === undefined || sessionId === undefined
      ? {}
      : {
          onFork: (point: ForkPoint) => {
            tools.startFork(sessionId, point);
          },
          onSwitch: (target: SwitchTarget) => {
            tools.startSwitch(sessionId, target);
          },
        }),
  };
};

/** The fork's confirmation; "Open the fork" waits until the Node lists the new Session. */
const ForkHost = ({
  data,
  route,
}: {
  readonly data: PreviewData;
  readonly route: Route;
}) => {
  const navigate = useNavigate();
  const tools = useChatTools();
  if (tools === undefined) return null;
  const { askAgain, cancelFork, confirmFork, fork } = tools;
  const next =
    fork.status === "forked"
      ? sessionRouteOf(data, route, fork.sessionId)
      : undefined;
  const href = next === undefined ? undefined : pathOf(next);
  return (
    <ForkDialog
      fork={fork}
      onAskAgain={askAgain}
      onCancel={cancelFork}
      onConfirm={confirmFork}
      {...(href === undefined
        ? {}
        : {
            onOpen: () => {
              cancelFork();
              navigate(href);
            },
          })}
    />
  );
};

/** The way back from a Session full page to the chat or home it opened from. */
const BackLink = ({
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
const projectSwitchOf = (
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
const useSettingsOf = (chat: CentreChat | undefined, route: Route) => {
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
const useSessionHeader = (chat: CentreChat | undefined, route: Route) => {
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

type NodeActions = Pick<
  ConversationProps,
  "attachments" | "control" | "onReload" | "onSend" | "onStop" | "queue"
>;

/** A Session's Pause and Resume, bound to `route`; none where the source has none. */
const controlOn = (
  control: ControlPort | undefined,
  route: Route,
): Pick<ConversationProps, "control"> => {
  if (control === undefined) return {};
  const snapshot = control.snapshotOf(route);
  return {
    control: {
      pause: (onPreview) => {
        control.pause(route, onPreview);
      },
      read: (onRead) => {
        control.read(route, onRead);
      },
      resume: (onOutcome) => {
        control.resume(route, onOutcome);
      },
      ...(snapshot === undefined ? {} : { snapshot }),
    },
  };
};

/** The conversation's Node actions on `route`: send, stop, send now, edit or remove a queued message, and read again after a failed read. */
const useNodeActions = (route: Route): NodeActions => {
  const { attachments, control, queue, reload, send, stop } = usePreviewStore();
  return {
    ...(attachments === undefined
      ? {}
      : {
          attachments: {
            ...(attachments.file === undefined
              ? {}
              : {
                  file: (sha256, onFile) => {
                    attachments.file?.(route, sha256, onFile);
                  },
                }),
            policy: (onPolicy) => {
              attachments.policy(route, onPolicy);
            },
            read: attachments.read,
          },
        }),
    ...controlOn(control, route),
    ...(queue === undefined
      ? {}
      : {
          queue: {
            change: (queued, change, onOutcome) => {
              queue.change(route, { change, queued }, onOutcome);
            },
            text: (turnId, onText) => {
              queue.text(route, turnId, onText);
            },
          },
        }),
    ...(reload === undefined ? {} : { onReload: reload }),
    onSend: (text, options) => {
      send(route, text, options);
    },
    ...(stop === undefined
      ? {}
      : {
          onStop: (turnId, onOutcome) => {
            stop(route, turnId, onOutcome);
          },
        }),
  };
};

/** The header's Git chips and panel opener, with the Session sheet on phones. */
const headerEndOf = (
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

/**
 * The Session a chat holds, its chips over the composer, and `/goal`'s way
 * to open that Session's goal sheet with a draft. Every chat a Session
 * holds shows its chips: a Session's page, an Agent's chat and the Project
 * chat. `/goal` is Maia's where the chips (the goal chip) show.
 */
const useChatSession = (data: PreviewData, chat: CentreChat | undefined) => {
  const sessionId =
    chat === undefined
      ? undefined
      : conversationSessionOf(conversationDataOf(data), chat.show);
  const [draft, setDraft] = useState<GoalDraft>();
  const chips = useSessionChips(sessionId, draft);
  const editGoal = (text: string) => {
    if (sessionId !== undefined) setDraft({ sessionId, text });
  };
  const chipProps = { chips, sessionGoal: chips !== undefined };
  return { chipProps, editGoal, sessionId };
};

/** The route's conversation, with its header controls and links to other Sessions. */
const ChatBody = ({ route }: { readonly route: Route }) => {
  const navigate = useNavigate();
  const { data, drafts, panelOpen, togglePanel } = usePreviewStore();
  const nodeActions = useNodeActions(route);
  const chat = centreChatOf(data, route);
  const sessionTools = useSessionTools(
    chat?.show.kind === "session" ? chat.show.sessionId : undefined,
  );
  const sessionHeader = useSessionHeader(chat, route);
  const settings = useSettingsOf(chat, route);
  const usageLimit = useShellSource()?.sessions?.usageLimit;
  const { chipProps, editGoal, sessionId } = useChatSession(data, chat);
  const commands = useChatCommands(
    route,
    (href) => {
      navigate(href);
    },
    editGoal,
  );
  // The frame renders a page once the Node answered: an id it does not list is not found.
  if (
    chat === undefined ||
    subjectOf(conversationDataOf(data), chat.show) === undefined
  )
    return route.kind === "workspace" || route.kind === "new-loose" ? (
      <ProjectsHome data={data} workspaceId={route.workspaceId} />
    ) : (
      <NotFoundPanel homeHref="/preview" />
    );
  const sessionHref = (sessionId: string) => {
    const next = sessionRouteOf(data, route, sessionId);
    return next === undefined ? undefined : pathOf(next);
  };
  return (
    <>
      <ForkHost data={data} route={route} />
      <Conversation
        {...sessionTools}
        {...sessionHeader}
        {...settings}
        {...commands}
        {...chipProps}
        data={conversationDataOf(data)}
        drafts={drafts}
        headerEnd={headerEndOf(chat, { panelOpen, togglePanel })}
        headerStart={
          chat.back === undefined ? undefined : <BackLink back={chat.back} />
        }
        onOpenSession={(sessionId) => {
          const href = sessionHref(sessionId);
          if (href !== undefined) navigate(href);
        }}
        {...nodeActions}
        {...(sessionId === undefined || usageLimit === undefined
          ? {}
          : ({
              onUsageLimit: (turnId, action, onFailed) => {
                usageLimit({ action, sessionId, turnId }, onFailed);
              },
            } satisfies Pick<ConversationProps, "onUsageLimit">))}
        show={chat.show}
        {...projectSwitchOf(data, route, (href) => {
          navigate(href);
        })}
      />
    </>
  );
};

/** "Started ‹title› · Open" on the New Session draft, after a Mod+Enter start kept the page here. */
const StartedLine = ({
  started: { dismiss: handleDismiss, route, title },
}: {
  readonly started: StartedSession;
}) => (
  <p
    className="flex min-w-0 items-center gap-x-1.5 border-b border-[oklch(var(--shell-divider))] px-4 py-2 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]"
    role="status"
  >
    <span className="min-w-0 truncate">Started “{title}”</span>
    <span aria-hidden="true">·</span>
    <Link
      className="shrink-0 font-medium text-[oklch(var(--shell-text-primary))] underline-offset-2 hover:underline"
      href={pathOf(route)}
      onClick={handleDismiss}
    >
      Open
    </Link>
    <button
      aria-label="Dismiss"
      className="ml-auto grid size-6 shrink-0 place-items-center rounded-[var(--radius-control)] hover:bg-[oklch(var(--shell-row-hover))]"
      onClick={handleDismiss}
      type="button"
    >
      <X aria-hidden="true" className="size-3.5" strokeWidth={1.5} />
    </button>
  </p>
);

/**
 * The centre for a route. A Workspace's Home opens with "While you were
 * away" above its chat or its Projects; a New Session draft names the
 * Session its last background start opened.
 */
export const ChatView = ({ route: shown }: { readonly route: Route }) => {
  const navigate = useNavigate();
  const { data } = usePreviewStore();
  // A Workspace's New Session drafts in the Project used last while the Node keeps no Session outside one.
  const route = draftRouteOf(data, shown);
  const started = useShellSource()?.started;
  if (route.kind === "new-session" && started !== undefined)
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <StartedLine started={started} />
        <ChatBody route={route} />
      </div>
    );
  if (route.kind !== "workspace") return <ChatBody route={route} />;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <AwayRecap
        data={data}
        onOpen={(href) => {
          navigate(href);
        }}
        workspaceId={route.workspaceId}
      />
      <ChatBody route={route} />
    </div>
  );
};

"use client";

import { X } from "lucide-react";

import { AwayRecap } from "../../attention";
import {
  Conversation,
  type ConversationProps,
  subjectOf,
} from "../../conversation";
import {
  centreChatOf,
  conversationDataOf,
  draftRouteOf,
  pathOf,
  type Route,
  sessionRouteOf,
  type StartedSession,
  usePreviewStore,
  useShellSource,
} from "../../frame";
import { ShellLink as Link, useNavigate } from "../../navigation";
import { useChatCommands } from "../placeholders";

import {
  BackLink,
  headerEndOf,
  ProjectsHome,
  projectSwitchOf,
  useSessionHeader,
  useSettingsOf,
} from "./chat-header";
import {
  ForkHost,
  useChatSession,
  useNodeActions,
  useSessionTools,
} from "./chat-session";
import { NotFoundPanel } from "./states";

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

"use client";

import { useState } from "react";

import type { ForkPoint, PreviewData, SwitchTarget } from "../..";
import {
  ForkDialog,
  useChatTools,
  useHarnessCommands,
  useSessionFiles,
} from "../../chat-tools";
import {
  commandSessionOf,
  type ConversationProps,
  conversationSessionOf,
  type GoalDraft,
  useSessionChips,
} from "../../conversation";
import { useDock } from "../../dock";
import {
  type CentreChat,
  type ControlPort,
  conversationDataOf,
  pathOf,
  type Route,
  sessionRouteOf,
  usePreviewStore,
} from "../../frame";
import { useNavigate } from "../../navigation";

/**
 * A Session chat's Node tools: its changed files link to the Changes pane
 * at the file, Fork on the newest reply opens the fork's confirmation,
 * "New Session with…" in the picker opens the switch's, and its executor's
 * commands join the composer's menu. A Project's or an Agent's chat gets
 * none of them, nor does a Session without an executor (`commandSessionOf`).
 */
export const useSessionTools = (sessionId?: string) => {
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
export const ForkHost = ({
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
export const useNodeActions = (route: Route): NodeActions => {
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

/**
 * The Session a chat holds, its chips over the composer, and `/goal`'s way
 * to open that Session's goal sheet with a draft. Every chat a Session
 * holds shows its chips: a Session's page, an Agent's chat and the Project
 * chat. `/goal` is Maia's where the chips (the goal chip) show.
 */
export const useChatSession = (
  data: PreviewData,
  chat: CentreChat | undefined,
) => {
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

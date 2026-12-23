"use client";

import { type RefObject, useEffect, useRef } from "react";

import { Server } from "lucide-react";

import { isRunBusy } from "../../chat-tools";
import { ExecutorIcon } from "../../executor-icon";
import { HereNowStrip } from "../../presence";
import { SecretAsks } from "../../secrets";
import { AnswerDraftsProvider } from "../answer";
import { FindBar, FindButton, useFind } from "../find";
import { GoalBar } from "../goal-bar";
import type { ConversationSubject } from "../lookup";
import { Header } from "../lookup";
import { MachineChip } from "../machine";
import { focusMessageBar } from "../message";
import { EmptyState } from "../outbox";
import { isComposingKey, metaOf, summaryOf } from "../picker";
import { Transcript, TurnFooter } from "../transcript";

import { mayTakeFocus, openFocusOf } from "./focus";
import { Foot } from "./foot";
import {
  type ConversationViewProps,
  reachOf,
  runnableNamesOf,
  waitOf,
} from "./model";
import { ReadNotice } from "./read-notice";

const COMMAND_HINT = "Type / for commands";

const Top = ({
  choice,
  goal,
  harness,
  headerEnd,
  headerSessionActions,
  headerStart,
  onArchive,
  onEditGoal,
  onOpenProfile,
  onRename,
  pickerOptions,
  presence,
  subject,
}: ConversationViewProps) => {
  const summary = summaryOf(choice, pickerOptions);
  return (
    <>
      <Header
        agent={subject.kind === "agent" ? { onOpen: onOpenProfile } : undefined}
        end={headerEnd}
        machine={
          subject.machine === undefined ? undefined : (
            <MachineChip machine={subject.machine} />
          )
        }
        mark={subject.mark}
        meta={metaOf(summary, { machine: subject.machine === undefined })}
        metaMarks={
          <>
            {subject.machine === undefined ? (
              <Server
                aria-hidden="true"
                className="h-3.5 w-3.5 text-[oklch(var(--shell-text-secondary))]"
                strokeWidth={1.5}
              />
            ) : null}
            <ExecutorIcon decorative executorId={summary.executorId} />
          </>
        }
        name={subject.title}
        {...(onArchive === undefined ? {} : { onArchive })}
        {...(harness === undefined ||
        runnableNamesOf(harness.list)?.has("compact") !== true
          ? {}
          : {
              compactBusy:
                isRunBusy(harness.run) || waitOf(harness) !== undefined,
              onCompact: () => {
                harness.start({ name: "compact" });
              },
            })}
        {...(onRename === undefined ? {} : { onRename })}
        presence={
          presence === undefined ? undefined : (
            <HereNowStrip principals={presence} />
          )
        }
        scope={subject.scope}
        sessionActions={headerSessionActions}
        start={headerStart}
      />
      {goal === undefined ? null : <GoalBar goal={goal} onEdit={onEditGoal} />}
      <SecretAsks names={subject.secretNames} />
    </>
  );
};

/**
 * Brings what a chip names into view and focus: the queued messages. The
 * focus lands on the box, which a ring shows, never on a control inside
 * it, so an Enter after a jump sends nothing by itself.
 */
const jumpIn = (section: RefObject<HTMLElement | null>) => {
  const target = section.current?.querySelector<HTMLElement>("[data-queued]");
  target?.scrollIntoView({ block: "nearest" });
  target?.focus({ preventScroll: true });
};

/** Moves the focus to the conversation itself, where the frame's single keys act. */
const focusConversation = (section: RefObject<HTMLElement | null>) => {
  section.current?.focus({ preventScroll: true });
};

/**
 * Focuses an opened conversation (not its composer, see `openFocusOf`)
 * once per conversation, unless the person works the rail or the panel.
 */
const useOpenFocus = (
  section: RefObject<HTMLElement | null>,
  subject: ConversationSubject,
) => {
  const { key, kind } = subject;
  useEffect(() => {
    const element = section.current;
    if (element === null || openFocusOf(kind) !== "conversation") return;
    if (mayTakeFocus(document.activeElement, element.closest("main")))
      element.focus({ preventScroll: true });
  }, [key, kind, section]);
  useEffect(() => {
    const node = section.current;
    if (node === null) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (
        event.target !== node ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        isComposingKey(event)
      )
        return;
      if (event.key === "ArrowUp") focusMessageBar(node, true);
      else if (event.key === "i" || event.key === "Enter")
        node
          .querySelector<HTMLTextAreaElement>("textarea:not([disabled])")
          ?.focus();
      else return;
      event.preventDefault();
    };
    node.addEventListener("keydown", onKey);
    return () => {
      node.removeEventListener("keydown", onKey);
    };
  }, [section]);
};

/**
 * The centre of a conversation whose transcript the Node has not given yet:
 * its title and what the page already knows of it (its latest answer), never
 * that it has no messages. The strip above says how the read goes.
 */
const NotYetRead = ({ subject }: { readonly subject: ConversationSubject }) => (
  <div className="flex flex-1 flex-col items-center justify-center gap-y-2 px-[var(--shell-chat-pad-x)] text-center">
    <h2 className="m-0 text-lg font-[var(--shell-fw-semibold)] leading-7 text-[oklch(var(--shell-text-primary))] md:text-2xl md:leading-8">
      {subject.emptyHeading}
    </h2>
    {subject.lastKnown === undefined ? null : (
      <p className="m-0 max-w-xl text-[length:var(--shell-fs-body)] text-[oklch(var(--shell-text-secondary))]">
        {subject.lastKnown}
      </p>
    )}
  </div>
);

const EmptyConversation = (props: ConversationViewProps) => {
  const { hrefOf, onAnswer, onDraftChange, onOpenSession, subject } = props;
  const reach = reachOf(props);
  return (
    <>
      {subject.read === undefined ? (
        <EmptyState
          heading={subject.emptyHeading}
          hint={reach.command || reach.panel ? COMMAND_HINT : undefined}
          hrefOf={hrefOf}
          line={subject.emptyLine}
          onOpenSession={onOpenSession}
          onSuggest={onDraftChange}
          suggestions={subject.suggestions}
          waiting={subject.waiting}
        />
      ) : (
        // A read that has not answered, failed or met a busy Node never says the conversation has no messages.
        <NotYetRead subject={subject} />
      )}
      {/* A question, a failure or a working turn needs the person even before the first message shows. */}
      <div className="mx-auto w-full max-w-[56rem] shrink-0 px-[var(--shell-chat-pad-x)] empty:hidden">
        <TurnFooter onAnswer={onAnswer} turn={subject.turn} />
      </div>
    </>
  );
};

/**
 * One conversation, whoever the person talks to: a Project's manager, a Session shown
 * full page, an Agent's chat or a new Session with no messages. The view
 * renders and nothing more. Each state, choice and send arrives as a prop or
 * leaves as a callback, so the Session launcher can render an empty `subject` too.
 */
export const ConversationView = (props: ConversationViewProps) => {
  const { harness, hrefOf, mentions, onAnswer, onArchiveSession } = props;
  const { files, onFork, onOpenFile, onReload, onRetry, readFile } = props;
  const { headerEnd, historyFind, onOpenSession, onStopSession, subject } =
    props;
  const find = useFind(historyFind, subject.messages);
  const section = useRef<HTMLElement>(null);
  useOpenFocus(section, subject);
  return (
    <section
      aria-label={subject.title}
      className="flex h-full min-h-0 min-w-0 flex-col bg-[oklch(var(--shell-canvas))] focus-visible:outline-offset-[-2px]"
      ref={section}
      // Focusable by script alone: the conversation holds the focus between the rail and the composer.
      tabIndex={-1}
    >
      <Top
        {...props}
        headerEnd={
          <>
            <FindButton find={find} />
            {headerEnd}
          </>
        }
      />
      <FindBar find={find} />
      <ReadNotice onReload={onReload} read={subject.read} />
      {/* The question card moves from the empty conversation into the transcript; its pick stays. */}
      <AnswerDraftsProvider>
        {find.messages.length === 0 ? (
          <EmptyConversation {...props} />
        ) : (
          <Transcript
            cards={subject.kind === "project"}
            commandNames={runnableNamesOf(harness?.list)}
            files={files}
            findHit={find.hit}
            findQuery={find.query}
            hrefOf={hrefOf}
            key={find.older ? "history-window" : "live-history"}
            mentions={mentions}
            messages={find.messages}
            onAnswer={onAnswer}
            onArchive={onArchiveSession}
            onFork={onFork}
            onJumpLatest={find.older ? find.close : undefined}
            onOpenFile={onOpenFile}
            onOpenSession={onOpenSession}
            onRetry={onRetry}
            onStop={onStopSession}
            readFile={readFile}
            running={subject.running}
            turn={subject.turn}
          />
        )}
      </AnswerDraftsProvider>
      <Foot
        {...props}
        onJump={() => {
          jumpIn(section);
        }}
        onLeave={() => {
          focusConversation(section);
        }}
      />
    </section>
  );
};

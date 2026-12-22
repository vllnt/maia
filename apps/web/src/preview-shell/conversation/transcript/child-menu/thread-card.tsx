import { ChevronRight } from "lucide-react";

import { AsciiSpinner } from "../../../ascii";
import { ExecutorIcon, executorNameOf } from "../../../executor-icon";
import { ShellLink as Link } from "../../../navigation";
import { ExecutorMark } from "../../marks";

import { ChildMenu } from "./child-menu";
import type { ChildRowProps } from "./child-row";

export type ThreadCardProps = Omit<ChildRowProps, "connector">;

const CARD =
  "flex min-h-12 min-w-0 flex-1 items-center gap-x-3 rounded-[var(--radius-surface)] border border-[oklch(var(--shell-frame-border))] bg-[oklch(var(--shell-composer-bg))] px-3 py-2 text-left outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]";

/**
 * A child Session the manager started, as a card in a Project chat: the
 * executor, the title and whether it runs. Opening it calls `onOpen` or
 * follows `hrefOf`, as the inline row does.
 */
export const ThreadCard = ({
  hrefOf,
  onArchive,
  onOpen,
  onStop,
  running = false,
  session,
}: ThreadCardProps) => {
  const open = () => {
    onOpen?.(session.id);
  };
  const content = (
    <>
      {session.executorId === undefined ? (
        <ExecutorMark className="h-4 w-4" kind={session.executor} />
      ) : (
        <ExecutorIcon decorative executorId={session.executorId} />
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-primary))]">
          {session.title}
        </span>
        <span className="flex items-center gap-x-1.5 truncate text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-muted))]">
          {running ? <AsciiSpinner label="Running" motion="run" /> : null}
          {running ? "Running" : "Session"}
          {session.executorId === undefined
            ? null
            : ` · ${executorNameOf(session.executorId)}`}
        </span>
      </span>
      <ChevronRight
        aria-hidden="true"
        className="h-3.5 w-3.5 shrink-0 text-[oklch(var(--shell-text-muted))]"
        strokeWidth={1.5}
      />
    </>
  );
  return (
    <div className="flex items-center">
      {hrefOf === undefined ? (
        <button
          aria-label={`Open Session: ${session.title}`}
          className={CARD}
          onClick={open}
          type="button"
        >
          {content}
        </button>
      ) : (
        <Link
          aria-label={`Open Session: ${session.title}`}
          className={CARD}
          href={hrefOf(session.id)}
          onClick={open}
        >
          {content}
        </Link>
      )}
      <ChildMenu
        onArchive={onArchive}
        onOpen={open}
        onStop={onStop}
        sessionId={session.id}
        title={session.title}
      />
    </div>
  );
};

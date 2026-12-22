import type { ChildSessionRef } from "../../..";
import { AsciiSpinner } from "../../../ascii";
import { ExecutorIcon } from "../../../executor-icon";
import { ShellLink as Link } from "../../../navigation";
import { ExecutorMark } from "../../marks";

import { ChildMenu } from "./child-menu";
import type { Connector } from "./flow";

export type ChildRowProps = {
  readonly connector: Connector;
  /** Gives each row a real link, for an app that routes by URL. */
  readonly hrefOf?: (sessionId: string) => string;
  readonly onArchive?: (sessionId: string) => void;
  /** Called with the Session id when the person opens the row. */
  readonly onOpen?: (sessionId: string) => void;
  readonly onStop?: (sessionId: string) => void;
  /** Shows the ASCII spinner after the title while the Session runs. */
  readonly running?: boolean;
  readonly session: ChildSessionRef;
};

/** The elbow's box: its start and its height, so it ends at the icon's centre (12 px into the row). */
const ELBOW: Readonly<Record<Exclude<Connector, "none">, string>> = {
  join: "-top-3 h-6",
  start: "-top-2.5 h-[1.375rem]",
  tail: "top-0 h-3",
};

const MAIN =
  "flex h-[var(--shell-child-row-h)] min-w-0 items-center gap-x-[var(--shell-child-gap)] rounded-md pl-[var(--shell-child-indent)] text-left outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]";

const TITLE =
  "truncate text-[length:var(--shell-fs-row)] font-normal leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-soft))]";

/**
 * A child Session the manager started, inline under the message that started
 * it: elbow, executor glyph, title and a "..." menu. Opening it calls
 * `onOpen` or follows `hrefOf`.
 */
export const ChildRow = ({
  connector,
  hrefOf,
  onArchive,
  onOpen,
  onStop,
  running = false,
  session,
}: ChildRowProps) => {
  const open = () => {
    onOpen?.(session.id);
  };
  const content = (
    <>
      {session.executorId === undefined ? (
        <ExecutorMark
          className="h-[var(--shell-child-icon)] w-[var(--shell-child-icon)]"
          kind={session.executor}
        />
      ) : (
        <ExecutorIcon
          className="h-[var(--shell-child-icon)] w-[var(--shell-child-icon)]"
          decorative
          executorId={session.executorId}
        />
      )}
      <span className={TITLE}>{session.title}</span>
      {running ? <AsciiSpinner label="Running" motion="run" /> : null}
    </>
  );
  return (
    <div className="relative flex h-[var(--shell-child-row-h)] items-center">
      {connector === "none" ? null : (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute left-[3px] w-3 rounded-bl-[6px] border-b border-l border-[oklch(var(--shell-connector))] ${ELBOW[connector]}`}
        />
      )}
      {hrefOf === undefined ? (
        <button
          aria-label={`Open Session: ${session.title}`}
          className={MAIN}
          onClick={open}
          type="button"
        >
          {content}
        </button>
      ) : (
        <Link
          aria-label={`Open Session: ${session.title}`}
          className={MAIN}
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

import { hoverTextOf } from "../../../words";
import { ShellLink as Link } from "../../navigation";
import { TONE_TEXT } from "../../settings";
import type { WaitingSession } from "../lookup";
import { ExecutorMark } from "../marks";

export type WaitingProps = {
  /** Gives each row a real link, for an app that routes by URL. */
  readonly hrefOf?: (sessionId: string) => string;
  /** Called with the Session id when the person opens a row. */
  readonly onOpenSession?: (sessionId: string) => void;
  readonly sessions: readonly WaitingSession[];
};

/** A reason's colour: yellow while the Session waits on the person, red once it broke. */
const REASON_TEXT: Readonly<Record<WaitingSession["tone"], string>> = {
  failed: TONE_TEXT.broken,
  "needs-you": TONE_TEXT["needs-you"],
};

const ROW =
  "flex h-10 w-full items-center gap-x-3 rounded-lg px-3 text-left text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]";

/**
 * The Sessions that wait on the person, under an empty chat: the empty chat
 * doubles as a short inbox. Each row says why at every width, yellow while
 * it waits and red once it broke, and opens the Session to answer it.
 * Nothing renders when none waits.
 */
export const Waiting = ({ hrefOf, onOpenSession, sessions }: WaitingProps) => {
  if (sessions.length === 0) return null;
  return (
    <section
      aria-label={`Needs you (${sessions.length})`}
      className="mt-6 w-full max-w-xl text-left"
    >
      <h3 className="m-0 px-3 pb-1 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] uppercase leading-[var(--shell-lh-meta)] tracking-wide text-[oklch(var(--shell-text-secondary))]">
        Needs you ({sessions.length})
      </h3>
      <ul className="m-0 list-none p-0">
        {sessions.map(({ detail, executor, id, line, title, tone }) => {
          // The title keeps its room: the line is short and cut, and its tooltip holds the whole line, then the Node's own words.
          const content = (
            <>
              <ExecutorMark className="h-4 w-4 shrink-0" kind={executor} />
              <span
                className="min-w-0 flex-1 truncate text-[oklch(var(--shell-text-primary))]"
                title={title}
              >
                {title}
              </span>
              <span
                className={`min-w-0 max-w-[45%] truncate ${REASON_TEXT[tone]}`}
                title={hoverTextOf(line, detail)}
              >
                {line}
              </span>
            </>
          );
          return (
            <li key={id}>
              {hrefOf === undefined ? (
                <button
                  className={ROW}
                  onClick={() => {
                    onOpenSession?.(id);
                  }}
                  type="button"
                >
                  {content}
                </button>
              ) : (
                <Link
                  className={ROW}
                  href={hrefOf(id)}
                  onClick={() => {
                    onOpenSession?.(id);
                  }}
                >
                  {content}
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
};

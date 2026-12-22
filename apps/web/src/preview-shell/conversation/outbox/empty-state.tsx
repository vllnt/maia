import { Waiting, type WaitingProps } from "./waiting";

export type EmptyStateProps = Pick<WaitingProps, "hrefOf" | "onOpenSession"> & {
  /** The name, "What should we work on in <Project>?" or "Chat with <Agent>". */
  readonly heading: string;
  /** One quiet line under the chips, such as how to open the command menu. */
  readonly hint?: string;
  readonly line: string;
  /** Called with a chip's text; the view puts it in the composer. */
  readonly onSuggest?: (text: string) => void;
  /** Three or four first messages, as chips; none shows no chips. */
  readonly suggestions: readonly string[];
  /** Sessions that wait on the person; none shows no strip. */
  readonly waiting?: WaitingProps["sessions"];
};

const NO_WAITING: WaitingProps["sessions"] = [];

/**
 * A conversation with no messages: its heading, one line, a row of ways to
 * start, a hint and the Sessions that wait on the person. The composer under
 * it takes the focus.
 */
export const EmptyState = ({
  heading,
  hint,
  hrefOf,
  line,
  onOpenSession,
  onSuggest,
  suggestions,
  waiting = NO_WAITING,
}: EmptyStateProps) => (
  <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-y-2 overflow-y-auto px-[var(--shell-chat-pad-x)] py-6 text-center">
    <h2 className="m-0 text-lg font-[var(--shell-fw-semibold)] leading-7 text-[oklch(var(--shell-text-primary))] md:text-2xl md:leading-8">
      {heading}
    </h2>
    <p className="m-0 max-w-sm text-[length:var(--shell-fs-body)] leading-[var(--shell-lh-body)] text-[oklch(var(--shell-text-secondary))]">
      {line}
    </p>
    {suggestions.length === 0 ? null : (
      <ul
        aria-label="Suggestions"
        className="m-0 mt-3 flex max-w-xl list-none flex-wrap justify-center gap-2 p-0"
      >
        {suggestions.map((text) => (
          <li key={text}>
            <button
              className="rounded-full border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] px-3 py-1.5 text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-primary))] outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]"
              onClick={() => {
                onSuggest?.(text);
              }}
              type="button"
            >
              {text}
            </button>
          </li>
        ))}
      </ul>
    )}
    {hint === undefined ? null : (
      <p className="m-0 mt-1 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-muted))]">
        {hint}
      </p>
    )}
    <Waiting hrefOf={hrefOf} onOpenSession={onOpenSession} sessions={waiting} />
  </div>
);

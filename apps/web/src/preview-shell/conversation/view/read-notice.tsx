import type { TranscriptRead } from "../..";

const STRIP =
  "mx-auto flex w-full max-w-[56rem] shrink-0 items-center gap-x-1.5 px-[var(--shell-chat-pad-x)] pt-2 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)]";

/** What the strip says of a read that left no transcript, by how it went. */
const FAILED_TEXT: Readonly<Record<"busy" | "failed", string>> = {
  busy: "Couldn't load the transcript yet: the Node is busy",
  failed: "Couldn't load the transcript",
};

/**
 * How the last read of the transcript went, under the header: "Refreshing…"
 * while the Node is busy (the messages it showed stay), "Loading the
 * transcript…" before the first answer, or that the read failed or met a
 * busy Node before any transcript, with Retry. Nothing once the Node
 * answered the read.
 */
export const ReadNotice = ({
  onReload,
  read,
}: {
  /** Reads the transcript again; absent shows no Retry. */
  readonly onReload?: () => void;
  readonly read?: TranscriptRead;
}) => {
  if (read === undefined) return null;
  if (read === "refreshing" || read === "loading")
    return (
      <p
        className={`m-0 ${STRIP} text-[oklch(var(--shell-text-secondary))]`}
        role="status"
      >
        {read === "loading" ? "Loading the transcript…" : "Refreshing…"}
      </p>
    );
  return (
    <div className={`${STRIP} text-[oklch(var(--status-failed))]`} role="alert">
      <span>{FAILED_TEXT[read]}</span>
      {onReload === undefined ? null : (
        <>
          <span aria-hidden="true">·</span>
          <button
            className="rounded-[var(--radius-control)] px-1 font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))] underline underline-offset-2 outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]"
            onClick={onReload}
            type="button"
          >
            Retry
          </button>
        </>
      )}
    </div>
  );
};

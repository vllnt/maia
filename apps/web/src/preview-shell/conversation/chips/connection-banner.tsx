import { cn } from "@vllnt/ui";
import { KeyRound, Unplug } from "lucide-react";

import { type NodeLink, useShellSource } from "../../frame";
import { useNodeName } from "../../session-card";
import { TONE_TEXT, WARNING_SURFACE } from "../../settings";

/** The name the banner gives a Node whose name the page has not read. */
export const UNNAMED_NODE = "The Node";

/** The clock time of the next try, to the second: it stays put while the page waits. */
export const nextTryTime = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  hourCycle: "h23",
  minute: "2-digit",
  second: "2-digit",
});

/** What the banner says of a link that is not connected. */
export type LinkNotice = {
  /** Why the link is down, when the connection says. */
  readonly detail: string;
  /** The tries that failed in a row and when the next goes, while it reconnects. */
  readonly next?: { readonly at: number; readonly attempt: number };
  /** Whether Retry now can help: not once the Node ended the session. */
  readonly retry: boolean;
  readonly title: string;
};

/** The banner's words for `link` on `machine`; none while connected. */
export const linkNoticeOf = (
  link: NodeLink,
  machine: string,
): LinkNotice | undefined => {
  switch (link.kind) {
    case "authExpired":
      return {
        detail: "The Node ended this sign-in. Sign in again to keep working.",
        retry: false,
        title: `Your sign-in to ${machine} expired`,
      };
    case "connected":
      return undefined;
    case "offline":
      return {
        detail: link.reason,
        retry: true,
        title: `${machine} is offline`,
      };
    case "reconnecting":
      return {
        detail: link.reason,
        next: { at: link.nextAt, attempt: link.attempt },
        retry: true,
        title: `${machine} is reconnecting`,
      };
  }
};

const ACTION =
  "min-h-11 shrink-0 rounded-[var(--radius-control)] px-2 font-medium hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] min-[1100px]:min-h-7";

/** The attempt count and the clock time of the next try. */
const NextTry = ({
  next,
}: {
  readonly next: NonNullable<LinkNotice["next"]>;
}) => (
  <span className="text-[oklch(var(--shell-text-secondary))]">
    Attempt {next.attempt}, next try at{" "}
    <time dateTime={new Date(next.at).toISOString()}>
      {nextTryTime.format(next.at)}
    </time>
  </span>
);

/** The banner over the composer while the link to the Node is down: what happened, why, and Retry now. */
export const ConnectionNotice = ({
  notice,
  onRetry,
}: {
  readonly notice: LinkNotice;
  readonly onRetry?: () => void;
}) => (
  <div
    aria-label="Connection to the Node"
    className={cn(
      "mb-[var(--shell-composer-gap)] flex w-full flex-wrap items-center gap-x-2 rounded-[var(--radius-control)] px-2 text-[length:var(--shell-fs-row)] text-[oklch(var(--shell-text-primary))]",
      WARNING_SURFACE,
    )}
    role="group"
  >
    {notice.retry ? (
      <Unplug
        aria-hidden="true"
        className={cn("size-4 shrink-0", TONE_TEXT["needs-you"])}
      />
    ) : (
      <KeyRound
        aria-hidden="true"
        className={cn("size-4 shrink-0", TONE_TEXT["needs-you"])}
      />
    )}
    <div className="flex min-w-0 flex-1 flex-col py-1" role="status">
      <span className="font-medium">{notice.title}</span>
      <span className="break-words">{notice.detail}</span>
      {notice.next === undefined ? null : <NextTry next={notice.next} />}
    </div>
    {notice.retry && onRetry !== undefined ? (
      <button className={ACTION} onClick={onRetry} type="button">
        Retry now
      </button>
    ) : null}
  </div>
);

/** The banner with the name of the Node the page reads, read while it shows. */
const NamedNotice = ({
  link,
  onRetry,
}: {
  readonly link: NodeLink;
  readonly onRetry?: () => void;
}) => {
  const notice = linkNoticeOf(link, useNodeName() ?? UNNAMED_NODE);
  return notice === undefined ? null : (
    <ConnectionNotice
      notice={notice}
      {...(onRetry === undefined ? {} : { onRetry })}
    />
  );
};

/** The link to the Node as the live source says it; nothing while connected. */
export const ConnectionBanner = () => {
  const source = useShellSource();
  const link = source?.link;
  if (link === undefined || link.kind === "connected") return null;
  return (
    <NamedNotice
      link={link}
      {...(source?.retryNow === undefined ? {} : { onRetry: source.retryNow })}
    />
  );
};

import { cn } from "@vllnt/ui";
import { TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

import {
  ActionButton,
  FOCUS,
  LinkButton,
  MEDIUM,
  META_TEXT,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
} from "..";

/**
 * The one page-level error state: what failed, one sentence of cause, Retry
 * and a way out, and the request id behind a disclosure. The id selects with
 * one click, so a person can paste it into a report.
 */
export const ErrorState = ({
  children,
  home,
  requestId,
  retry,
  title,
}: {
  readonly children: ReactNode;
  readonly home: { readonly href: string; readonly label: string };
  readonly requestId?: string;
  readonly retry: () => void;
  readonly title: string;
}) => (
  <div
    className="mx-auto flex max-w-[26rem] flex-col items-center gap-y-3 px-4 py-10 text-center"
    role="alert"
  >
    <TriangleAlert
      aria-hidden="true"
      className="size-5 text-[oklch(var(--status-failed))]"
      strokeWidth={1.5}
    />
    <p
      className={cn(
        "text-[length:var(--shell-fs-body)] leading-[var(--shell-lh-body)]",
        MEDIUM,
        PRIMARY,
      )}
    >
      {title}
    </p>
    <p className={cn("-mt-1.5", ROW_TEXT, SECONDARY)}>{children}</p>
    <div className="flex flex-wrap justify-center gap-2">
      <ActionButton onClick={retry} primary>
        Retry
      </ActionButton>
      <LinkButton href={home.href}>{home.label}</LinkButton>
    </div>
    <details className={cn("w-full pt-2 text-left", META_TEXT, SECONDARY)}>
      <summary
        className={cn(
          "inline-block cursor-pointer rounded-sm px-1 py-0.5",
          FOCUS,
        )}
      >
        Details
      </summary>
      <p className="mt-1 px-1">
        Request ID{" "}
        <code className="select-all font-mono">
          {requestId ?? "not reported"}
        </code>
      </p>
    </details>
  </div>
);

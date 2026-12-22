import { type ReactNode, useId } from "react";

import type { StatusTone } from "@maiaos/client-core/status-tone";
import { cn } from "@vllnt/ui";
import {
  Circle,
  CircleDashed,
  Hexagon,
  Info,
  Network,
  Triangle,
} from "lucide-react";

import type { ExecutorKind } from "../..";
import { AsciiSpinner } from "../../ascii";
import { executorNameOf } from "../../executor-icon";
import { ShellLink as Link } from "../../navigation";

import type { ConnectionRecord } from "./model";

/** The type roles of the shell reference (SPEC section 3), as class strings. */
export const ROW_TEXT =
  "text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)]";
export const META_TEXT =
  "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)]";
export const CAPS_TEXT =
  "text-[length:var(--shell-fs-caps)] font-[var(--shell-fw-semibold)] uppercase leading-[var(--shell-lh-meta)] tracking-[var(--shell-caps-tracking)]";
export const MEDIUM = "font-[var(--shell-fw-medium)]";
export const PRIMARY = "text-[oklch(var(--shell-text-primary))]";
export const SECONDARY = "text-[oklch(var(--shell-text-secondary))]";
export const MUTED = "text-[oklch(var(--shell-text-muted))]";

/** A visible focus ring on the canvas: the secondary text colour, 2px, off the edge. */
export const FOCUS =
  "outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[oklch(var(--shell-text-secondary))]";

/** A text field in the shell's look; its focus ring replaces the UI kit's. */
export const INPUT =
  "h-9 [@media(pointer:coarse)]:min-h-11 rounded-[var(--shell-rail-row-radius)] border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] px-3 py-0 text-[length:var(--shell-fs-row)] text-[oklch(var(--shell-text-primary))] placeholder:text-[oklch(var(--shell-text-placeholder))] md:text-[length:var(--shell-fs-row)] focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[oklch(var(--shell-text-secondary))]";

/** A switch in the shell's look: black or white when on, a quiet track when off. */
export const SWITCH = `${FOCUS} focus-visible:ring-0 focus-visible:ring-offset-0 data-[state=checked]:bg-[oklch(var(--shell-text-primary))] data-[state=unchecked]:bg-[oklch(var(--shell-text-placeholder))]`;

/** A tab in the shell's look: filled when selected, quiet when not. */
export const TAB =
  "h-8 [@media(pointer:coarse)]:min-h-11 rounded-[var(--shell-rail-row-radius)] px-3 py-0 text-[length:var(--shell-fs-row)] font-[var(--shell-fw-medium)] focus-visible:ring-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[oklch(var(--shell-text-secondary))] data-[state=active]:bg-[oklch(var(--shell-bubble-bg))] data-[state=active]:text-[oklch(var(--shell-text-primary))] data-[state=inactive]:text-[oklch(var(--shell-text-secondary))] data-[state=inactive]:hover:bg-[oklch(var(--shell-row-hover))] data-[state=inactive]:hover:text-[oklch(var(--shell-text-primary))]";

/** A dialog or a sheet in the shell's look; its description takes `DIALOG_TEXT`. */
export const DIALOG =
  "border-[oklch(var(--shell-frame-border))] bg-[oklch(var(--shell-canvas))] text-[oklch(var(--shell-text-primary))]";
export const DIALOG_TEXT = "text-[oklch(var(--shell-text-secondary))]";

/** A native select in the shell's look. */
export const SELECT =
  "h-9 [@media(pointer:coarse)]:min-h-11 max-w-full rounded-[var(--shell-rail-row-radius)] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] px-2 text-[length:var(--shell-fs-row)] text-[oklch(var(--shell-text-primary))] dark:[color-scheme:dark] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[oklch(var(--shell-text-secondary))] disabled:opacity-50";

/** A row's padding: the Density setting trims it (`data-density` on the page frame). */
const ROW_PADDING = "px-4 py-2.5 group-data-[density=compact]/settings:py-1.5";

const SURFACE =
  "overflow-hidden rounded-[var(--shell-composer-radius)] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))]";
const RULES = "divide-y divide-[oklch(var(--shell-divider))]";

/**
 * A titled group of rows: the caps heading with its count, then one raised
 * surface the rows share, like a Sessions-panel group.
 */
export const Block = ({
  children,
  count,
  title,
}: {
  readonly children: ReactNode;
  readonly count?: number;
  readonly title: string;
}) => {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-2">
      <div className="flex items-baseline gap-x-2 px-1">
        <h2 className={cn(CAPS_TEXT, SECONDARY)} id={id}>
          {title}
        </h2>
        {count === undefined ? null : (
          <span className={cn(CAPS_TEXT, MUTED, "tabular-nums")}>{count}</span>
        )}
      </div>
      <div className={SURFACE}>{children}</div>
    </section>
  );
};

/** The rows of a Block that read as label and value. */
export const FieldList = ({ children }: { readonly children: ReactNode }) => (
  <dl className={RULES}>{children}</dl>
);

/** The rows of a Block that are items of a list. */
export const ItemList = ({ children }: { readonly children: ReactNode }) => (
  <ul className={RULES}>{children}</ul>
);

export const Item = ({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) => <li className={cn(ROW_PADDING, className)}>{children}</li>;

export const Field = ({
  children,
  label,
}: {
  readonly children: ReactNode;
  readonly label: string;
}) => (
  <div
    className={cn(
      ROW_PADDING,
      "flex flex-col gap-y-0.5 sm:flex-row sm:items-center sm:gap-x-4",
    )}
  >
    <dt className={cn(ROW_TEXT, SECONDARY, "sm:w-44 sm:shrink-0")}>{label}</dt>
    <dd className={cn(ROW_TEXT, PRIMARY, "m-0 min-w-0 flex-1 break-words")}>
      {children}
    </dd>
  </div>
);

/** A field the Node cannot answer yet: it says so, and why, instead of showing a value. */
export const GapField = ({
  label,
  reason,
}: {
  readonly label: string;
  readonly reason: string;
}) => (
  <Field label={label}>
    <span className={cn("inline-flex items-center gap-x-1.5", MUTED)}>
      <CircleDashed aria-hidden="true" className="size-3.5 shrink-0" />
      Not available yet
    </span>
    <span className={cn("mt-0.5 block", META_TEXT, MUTED)}>{reason}</span>
  </Field>
);

/**
 * The last row of a Block: what an action does, and the action. It stacks
 * below `sm` so the button never squeezes the words.
 */
export const ActionRow = ({
  children,
  detail,
  title,
}: {
  readonly children: ReactNode;
  readonly detail: string;
  readonly title: string;
}) => (
  <div
    className={cn(
      ROW_PADDING,
      "flex flex-col gap-y-2 border-t border-[oklch(var(--shell-divider))] sm:flex-row sm:items-center sm:justify-between sm:gap-x-4",
    )}
  >
    <div className="min-w-0">
      <p className={cn(ROW_TEXT, MEDIUM, PRIMARY)}>{title}</p>
      <p className={cn(META_TEXT, SECONDARY)}>{detail}</p>
    </div>
    {children}
  </div>
);

/**
 * The colour of each status tone, from the @vllnt/ui semantic tokens. The
 * UI picks a status colour here and nowhere else (`parts.test.ts`); gray and
 * in-motion statuses keep the neutral secondary text.
 */
export const TONE_TEXT: Readonly<Record<StatusTone, string>> = {
  broken: "text-[oklch(var(--destructive))]",
  busy: "text-[oklch(var(--shell-text-secondary))]",
  "needs-you": "text-[oklch(var(--warning))]",
  off: "text-[oklch(var(--shell-text-secondary))]",
  ok: "text-[oklch(var(--success))]",
};

/** The tinted edge of each status tone, for a chip or a card that carries one. */
export const TONE_BORDER: Readonly<Record<StatusTone, string>> = {
  broken: "border-[oklch(var(--destructive)/0.5)]",
  busy: "border-[oklch(var(--shell-divider))]",
  "needs-you": "border-[oklch(var(--warning)/0.5)]",
  off: "border-[oklch(var(--shell-divider))]",
  ok: "border-[oklch(var(--success)/0.5)]",
};

/** The tinted border and background for a warning banner. */
export const WARNING_SURFACE =
  "border border-[oklch(var(--warning)/0.6)] bg-[oklch(var(--warning)/0.12)]";

/**
 * A status in words with a mark before them: a dot in the tone's colour,
 * or the ASCII spinner for a status in motion. The words carry the
 * meaning and the colour repeats it. `plain` drops the pill for dense rows.
 */
export const StatusChip = ({
  children,
  plain = false,
  tone,
}: {
  readonly children: ReactNode;
  readonly plain?: boolean;
  readonly tone: StatusTone;
}) => (
  <span
    className={cn(
      "inline-flex min-h-5 max-w-full shrink-0 items-center gap-x-1.5",
      plain ? undefined : cn("rounded-full border px-2", TONE_BORDER[tone]),
      META_TEXT,
      MEDIUM,
      TONE_TEXT[tone],
    )}
    data-tone={tone}
  >
    {tone === "busy" ? (
      <span aria-hidden="true" className="shrink-0">
        <AsciiSpinner label="" />
      </span>
    ) : (
      <span
        aria-hidden="true"
        className="size-1.5 shrink-0 rounded-full bg-current"
      />
    )}
    {children}
  </span>
);

/** A field of a list the Node cannot answer yet: the item form of `GapField`. */
export const GapItem = ({
  reason,
  title,
}: {
  readonly reason: string;
  readonly title: string;
}) => (
  <Item>
    <p className={cn("flex items-center gap-x-1.5", ROW_TEXT, MUTED)}>
      <CircleDashed aria-hidden="true" className="size-3.5 shrink-0" />
      {title}: not available yet
    </p>
    <p className={cn("mt-0.5", META_TEXT, MUTED)}>{reason}</p>
  </Item>
);

/**
 * A quiet note under a section's lead: what the page cannot show, or what to
 * know first. `live` makes it a status a screen reader announces when it appears.
 */
export const Notice = ({
  children,
  live = false,
}: {
  readonly children: ReactNode;
  readonly live?: boolean;
}) => (
  <p
    className={cn(
      "flex gap-x-2 rounded-[var(--shell-rail-row-radius)] border border-[oklch(var(--shell-divider))] bg-[oklch(var(--shell-bubble-bg))] px-3 py-2",
      META_TEXT,
      SECONDARY,
    )}
    role={live ? "status" : "note"}
  >
    <Info aria-hidden="true" className="mt-px size-3.5 shrink-0" />
    <span className="min-w-0">{children}</span>
  </p>
);

const BUTTON =
  "inline-flex h-8 [@media(pointer:coarse)]:min-h-11 shrink-0 items-center justify-center gap-x-1.5 whitespace-nowrap rounded-[var(--shell-rail-row-radius)] border border-[oklch(var(--shell-composer-border))] px-3 hover:bg-[oklch(var(--shell-row-hover))] disabled:opacity-50";

/**
 * A plain link in the shell's text: the one place Settings reaches the
 * router's link, so the screens never import it themselves. `className`
 * styles it, such as a row link that covers its row.
 */
export const TextLink = ({
  children,
  className,
  href,
}: {
  readonly children: ReactNode;
  readonly className?: string;
  readonly href: string;
}) => (
  <Link className={className} href={href}>
    {children}
  </Link>
);

/** A link that looks like the shell's quiet button. */
export const LinkButton = ({
  children,
  href,
  onClick,
}: {
  readonly children: ReactNode;
  readonly href: string;
  /** Runs before the link navigates, such as keeping a choice the next page reads. */
  readonly onClick?: () => void;
}) => (
  <Link
    className={cn(BUTTON, ROW_TEXT, MEDIUM, PRIMARY, FOCUS)}
    href={href}
    onClick={onClick}
  >
    {children}
  </Link>
);

/** A button in the same look: outlined, or filled for the one main action. */
export const ActionButton = ({
  children,
  disabled = false,
  label,
  onClick,
  primary = false,
  submit = false,
}: {
  readonly children: ReactNode;
  readonly disabled?: boolean;
  /** The name a screen reader says when the visible words do not say what the button acts on. */
  readonly label?: string;
  readonly onClick?: () => void;
  /** The one main action of a place: filled instead of outlined. */
  readonly primary?: boolean;
  readonly submit?: boolean;
}) => (
  <button
    aria-label={label}
    className={cn(
      BUTTON,
      ROW_TEXT,
      MEDIUM,
      primary
        ? "border-transparent bg-[oklch(var(--shell-text-primary))] text-[oklch(var(--shell-canvas))] hover:bg-[oklch(var(--shell-text-primary)/0.9)]"
        : PRIMARY,
      FOCUS,
    )}
    disabled={disabled}
    {...(onClick === undefined ? {} : { onClick })}
    type={submit ? "submit" : "button"}
  >
    {children}
  </button>
);

/** The CLI an account signs in, by the name its icon announces; a gateway account says Gateway. */
export const cliNameOf = ({
  executor,
  executorId,
}: Pick<ConnectionRecord, "executor" | "executorId">): string => {
  if (executor === "gateway") return "Gateway";
  return executorId === undefined ? "CLI" : executorNameOf(executorId);
};

const MARKS = {
  alpha: Hexagon,
  beta: Triangle,
  gamma: Circle,
  gateway: Network,
} as const;

/** The neutral mark of an executor: Maia's own glyph, never a vendor's. */
export const ExecutorMark = ({
  kind,
}: {
  readonly kind: "gateway" | ExecutorKind;
}) => {
  const Mark = MARKS[kind];
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-7 shrink-0 items-center justify-center rounded-[var(--shell-rail-project-icon-radius)] bg-[oklch(var(--shell-bubble-bg))] text-[oklch(var(--shell-text-secondary))]"
    >
      <Mark className="size-[var(--shell-picker-icon)]" strokeWidth={1.5} />
    </span>
  );
};

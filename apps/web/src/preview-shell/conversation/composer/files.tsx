import { ImageIcon, Plus, X } from "lucide-react";
import type { ReactNode } from "react";

import { TOUCH_TARGET } from "../../../rows";
import { TONE_TEXT } from "../../settings";
import type { ComposerAttach } from "../attachments";

const SIDE = `inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full outline-none ${TOUCH_TARGET}`;

const LINE =
  "m-0 px-1 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)]";

/**
 * The "+" on the left: a file chooser for the files the Session takes.
 * Off, it says why in its name and title; with no attach at all it says
 * attaching is not available here.
 */
const AttachButton = ({ attach }: { readonly attach?: ComposerAttach }) => {
  if (attach?.off === undefined && attach !== undefined)
    return (
      <label
        className={`${SIDE} cursor-pointer text-[oklch(var(--shell-text-secondary))] focus-within:ring-2 focus-within:ring-[oklch(var(--shell-text-primary))] hover:bg-[oklch(var(--shell-row-hover))]`}
        title="Attach files"
      >
        <input
          accept={attach.accept}
          aria-label="Attach files"
          className="sr-only"
          multiple
          onChange={(event) => {
            attach.onAdd([...(event.target.files ?? [])]);
            event.target.value = "";
          }}
          type="file"
        />
        <Plus aria-hidden="true" className="h-4 w-4" strokeWidth={1.5} />
      </label>
    );
  const label =
    attach?.off === undefined
      ? "Attach (not available yet)"
      : `Attach files: ${attach.off}`;
  return (
    <button
      aria-label={label}
      className={`${SIDE} text-[oklch(var(--shell-text-secondary))]`}
      disabled
      title={attach?.off}
      type="button"
    >
      <Plus aria-hidden="true" className="h-4 w-4" strokeWidth={1.5} />
    </button>
  );
};

/** The files the next message carries, each with its size and a Remove. */
const FileChips = ({ attach }: { readonly attach?: ComposerAttach }) =>
  attach === undefined || attach.chips.length === 0 ? null : (
    <ul aria-label="Attached files" className="flex flex-wrap gap-1.5 px-1">
      {attach.chips.map(({ id, name, size }) => (
        <li
          className="inline-flex max-w-full items-center gap-x-1.5 rounded-[var(--radius-control)] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] py-0.5 pl-2 pr-0.5 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-primary))]"
          key={id}
        >
          <ImageIcon
            aria-hidden="true"
            className="h-3 w-3 shrink-0 text-[oklch(var(--shell-text-secondary))]"
            strokeWidth={1.5}
          />
          <span className="min-w-0 truncate">{name}</span>
          <span className="shrink-0 text-[oklch(var(--shell-text-secondary))]">
            {size}
          </span>
          <button
            aria-label={`Remove ${name}`}
            className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] ${TOUCH_TARGET}`}
            onClick={() => {
              attach.onRemove(id);
            }}
            type="button"
          >
            <X aria-hidden="true" className="h-3 w-3" strokeWidth={1.5} />
          </button>
        </li>
      ))}
    </ul>
  );

/** Why the last add left a file out, in plain words. */
const FileProblem = ({ attach }: { readonly attach?: ComposerAttach }) =>
  attach?.problem === undefined ? null : (
    <p className={`${LINE} ${TONE_TEXT.broken}`} role="alert">
      {attach.problem}
    </p>
  );

/** The files a drop or a paste carries, or none. */
const filesOf = (transfer: DataTransfer | null): readonly File[] =>
  transfer === null ? [] : [...transfer.files];

/**
 * A phone's one-line box: one grid row with the "+", the field and the
 * controls, the row under the field flattened into it. The field keeps its
 * place in the markup, so the same textarea keeps its focus, caret and
 * text as the box changes shape.
 */
const ONE_LINE =
  "max-md:rounded-full max-md:grid max-md:grid-cols-[auto_minmax(0,1fr)_auto] max-md:items-center max-md:gap-x-1 max-md:px-1";

/**
 * The composer's box: the field across its whole width, and under it one
 * row with the "+" on the left and `controls` on the right. On a phone a
 * `compact` box is one row instead (`data-compact`). Over the box,
 * the held files and why the last add left one out. Files dropped on the
 * box or pasted into it go to the attach's `onAdd`; with no attach, a drop
 * or a paste keeps its default.
 */
export const FileBox = ({
  attach,
  children,
  compact = false,
  controls,
}: {
  readonly attach?: ComposerAttach;
  /** The field. */
  readonly children: ReactNode;
  /** The draft fits one line: on a phone the field sits between "+" and the controls. */
  readonly compact?: boolean;
  /** The actions on the right of the row under the field. */
  readonly controls: ReactNode;
}) => {
  const take = (transfer: DataTransfer | null, prevent: () => void) => {
    const files = filesOf(transfer);
    if (attach === undefined || files.length === 0) return;
    prevent();
    attach.onAdd(files);
  };
  return (
    <>
      <FileChips {...(attach === undefined ? {} : { attach })} />
      <FileProblem {...(attach === undefined ? {} : { attach })} />
      <div
        className={`group/composer flex min-h-[var(--shell-composer-h)] flex-col rounded-[var(--shell-composer-radius)] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] px-3 focus-within:border-[oklch(var(--shell-text-muted))] ${compact ? ONE_LINE : "max-md:rounded-[1rem]"}`}
        data-compact={compact ? "" : undefined}
        data-composer-box=""
        onDragOver={(event) => {
          if (
            attach !== undefined &&
            event.dataTransfer.types.includes("Files")
          )
            event.preventDefault();
        }}
        onDrop={(event) => {
          take(event.dataTransfer, () => {
            event.preventDefault();
          });
        }}
        onPaste={(event) => {
          take(event.clipboardData, () => {
            event.preventDefault();
          });
        }}
      >
        {children}
        <div
          className={`flex items-center gap-x-2 pb-2 ${compact ? "max-md:contents" : ""}`}
        >
          <AttachButton {...(attach === undefined ? {} : { attach })} />
          <div className="flex min-w-0 flex-1 items-center justify-end gap-x-2">
            {controls}
          </div>
        </div>
      </div>
    </>
  );
};

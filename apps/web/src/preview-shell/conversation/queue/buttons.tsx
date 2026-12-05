import { Pencil, SendHorizontal, X } from "lucide-react";
import type { ReactNode } from "react";

const ICON_BUTTON =
  "grid size-6 shrink-0 place-items-center rounded-[var(--radius-control)] outline-none enabled:hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] disabled:opacity-50 [@media(pointer:coarse)]:size-11";

/** Hidden until a pointer hovers the row or the row holds the keyboard focus; always shown on a touch screen. */
const HOVER_ACTIONS =
  "flex shrink-0 items-center gap-x-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100";

export const ICON = {
  "aria-hidden": true,
  className: "h-3.5 w-3.5",
  strokeWidth: 1.5,
} as const;

/** A square icon button named by `label`, for a screen reader and as its tooltip. */
export const IconButton = ({
  children,
  disabled = false,
  label,
  onPress,
}: {
  readonly children: ReactNode;
  readonly disabled?: boolean;
  readonly label: string;
  readonly onPress: () => void;
}) => (
  <button
    aria-label={label}
    className={ICON_BUTTON}
    disabled={disabled}
    onClick={onPress}
    title={label}
    type="button"
  >
    {children}
  </button>
);

/** The start of a message in a button's name: enough to tell rows apart, short enough to hear. */
const named = (text: string) =>
  text.length <= 60 ? text : `${text.slice(0, 59)}…`;

/** A queued row's Send now, Edit and Remove, each naming the message it acts on. */
export const RowButtons = ({
  busy,
  onEdit,
  onPromote,
  onRemove,
  text,
}: {
  readonly busy: boolean;
  readonly onEdit: () => void;
  readonly onPromote: () => void;
  readonly onRemove: () => void;
  readonly text: string;
}) => {
  const name = named(text);
  return (
    <span className={HOVER_ACTIONS}>
      <IconButton
        disabled={busy}
        label={`Send now: ${name}`}
        onPress={onPromote}
      >
        <SendHorizontal {...ICON} />
      </IconButton>
      <IconButton
        disabled={busy}
        label={`Edit queued message: ${name}`}
        onPress={onEdit}
      >
        <Pencil {...ICON} />
      </IconButton>
      <IconButton
        disabled={busy}
        label={`Remove queued message: ${name}`}
        onPress={onRemove}
      >
        <X {...ICON} />
      </IconButton>
    </span>
  );
};

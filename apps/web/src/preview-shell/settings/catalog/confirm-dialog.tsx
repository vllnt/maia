"use client";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  cn,
} from "@vllnt/ui";

import { DIALOG, DIALOG_TEXT } from "./parts";

/** A branch name or a path has no break; it wraps anywhere rather than widen the dialog. */
const WRAP = "min-w-0 [overflow-wrap:anywhere]";

const BUTTON =
  "h-8 rounded-[var(--shell-rail-row-radius)] px-3 text-[length:var(--shell-fs-row)] font-[var(--shell-fw-medium)]";

/**
 * Asks before something ends: a sign-out or a revoke. The page reports the
 * choice, not the Node's answer, since the preview sends nothing. The words stay
 * in the dialog while it closes, so the caller keeps its target set.
 */
export const ConfirmDialog = ({
  confirm,
  description,
  onConfirm,
  onOpenChange,
  open,
  title,
}: {
  readonly confirm: string;
  readonly description: string;
  readonly onConfirm: () => void;
  readonly onOpenChange: (open: boolean) => void;
  readonly open: boolean;
  readonly title: string;
}) => (
  <AlertDialog onOpenChange={onOpenChange} open={open}>
    <AlertDialogContent className={DIALOG}>
      <AlertDialogHeader className={WRAP}>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription className={DIALOG_TEXT}>
          {description}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel
          className={cn(
            BUTTON,
            "border-[oklch(var(--shell-composer-border))] bg-transparent text-[oklch(var(--shell-text-primary))] hover:bg-[oklch(var(--shell-row-hover))]",
          )}
        >
          Cancel
        </AlertDialogCancel>
        <AlertDialogAction
          className={cn(
            BUTTON,
            "bg-[oklch(var(--shell-text-primary))] text-[oklch(var(--shell-canvas))] hover:bg-[oklch(var(--shell-text-primary)/0.9)]",
          )}
          onClick={onConfirm}
        >
          {confirm}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
);

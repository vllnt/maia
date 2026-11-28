"use client";

import {
  cn,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@vllnt/ui";

import type { Member } from "../access";

import type { AuditEvent } from "./model";
import { receiptRows } from "./view";

import {
  CAPS_TEXT,
  DIALOG,
  DIALOG_TEXT,
  META_TEXT,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
} from "..";

/** The receipt behind an event: what the Node recorded when it ran the operation. */
export const ReceiptSheet = ({
  event,
  members,
  onOpenChange,
  open,
}: {
  readonly event: AuditEvent;
  readonly members: readonly Member[];
  readonly onOpenChange: (open: boolean) => void;
  readonly open: boolean;
}) => (
  <Sheet onOpenChange={onOpenChange} open={open}>
    <SheetContent className={cn(DIALOG, "overflow-y-auto")} side="right">
      <SheetHeader>
        <SheetTitle>Receipt</SheetTitle>
        <SheetDescription className={DIALOG_TEXT}>
          {event.sentence}: {event.target}.
        </SheetDescription>
      </SheetHeader>
      <dl className="mt-4 space-y-3">
        {receiptRows(event, members).map(([label, value]) => (
          <div key={label}>
            <dt className={cn(CAPS_TEXT, SECONDARY)}>{label}</dt>
            <dd className={cn("m-0 break-words", ROW_TEXT, PRIMARY)}>
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <p className={cn("mt-4", META_TEXT, SECONDARY)}>
        The digest binds a confirmation to the exact input. A retry with the
        same idempotency key reuses this receipt.
      </p>
    </SheetContent>
  </Sheet>
);

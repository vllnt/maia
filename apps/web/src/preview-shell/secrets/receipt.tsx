"use client";

import type { SecretEntry, SecretSet } from "./slot";

const TOAST =
  "fixed bottom-4 left-1/2 z-50 m-0 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-x-3 rounded-[var(--radius-control)] border border-[oklch(var(--shell-divider))] bg-[oklch(var(--shell-composer-bg))] px-3 py-2 text-[length:var(--shell-fs-row)] text-[oklch(var(--shell-text-primary))] shadow-lg";
const DISMISS =
  "shrink-0 rounded-[var(--radius-control)] px-1.5 font-[var(--shell-fw-medium)] underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]";

/** The Node's receipt in the words `maia secret set` prints. */
export const receiptLineOf = ({ delivery, name, receiptId }: SecretSet) =>
  `${name} set. Receipt ${receiptId} (${delivery}).`;

/**
 * The last set's receipt, until the person dismisses it. It stands apart
 * from the request: the Node settles the request once the secret holds a value,
 * so the card that held the form leaves the Inbox and the Session.
 */
export const SecretReceipt = ({ entry }: { readonly entry: SecretEntry }) =>
  entry.state.status === "done" ? (
    <div className={TOAST} role="status">
      <span>{receiptLineOf(entry.state.value)}</span>
      <button
        className={DISMISS}
        onClick={() => {
          entry.reset();
        }}
        type="button"
      >
        Dismiss
      </button>
    </div>
  ) : null;

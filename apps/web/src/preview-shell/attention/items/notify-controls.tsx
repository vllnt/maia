"use client";

import { useState, useSyncExternalStore } from "react";

import { Effect } from "effect";

import { runInBrowser } from "../../../browser-store";

import { attentionLayer } from "./notices";
import {
  closeOffer,
  Notifier,
  type Permission,
  readNotifyOn,
  readOffer,
  readPermissionRequested,
  setNotifyOn,
} from "./notifier";

const unsubscribe = (): void => undefined;
const noSubscription = (): (() => void) => unsubscribe;

/** The browser's answer now; "default" while server-rendering. */
const readPermission = () =>
  Effect.runSync(
    Effect.gen(function* () {
      const notifier = yield* Notifier;
      return yield* notifier.permission;
    }).pipe(Effect.provide(attentionLayer)),
  );

const onServer = (): Permission => "default";
const offFirst = () => false;

type Choice = {
  readonly on: boolean;
  readonly permission: Permission;
};

/**
 * Whether OS notifications are on in this browser, and the browser's
 * permission; `toggle` asks the browser from the person's click. The
 * choice stays in this browser: one shared by a person's devices is G22.
 */
export const useNotifyChoice = () => {
  const stored = useSyncExternalStore(
    noSubscription,
    () => runInBrowser(readNotifyOn),
    offFirst,
  );
  const browser = useSyncExternalStore(
    noSubscription,
    readPermission,
    onServer,
  );
  const [changed, setChanged] = useState<Choice>();
  const choice: Choice = changed ?? { on: stored, permission: browser };
  const toggle = (on: boolean) => {
    Effect.runFork(
      setNotifyOn(on).pipe(
        Effect.tap((permission) =>
          Effect.sync(() => {
            setChanged({ on: on && permission === "granted", permission });
          }),
        ),
        Effect.provide(attentionLayer),
      ),
    );
  };
  return { ...choice, toggle };
};

const STATE_WORDS: Readonly<Record<Permission, string>> = {
  default: "The browser asks you the first time you turn them on.",
  denied:
    "The browser blocks notifications for this site. Allow them in the browser's site settings, then turn them on here.",
  granted: "The browser allows notifications for this site.",
  unsupported: "This browser shows no notifications.",
};

const ROW =
  "flex items-start justify-between gap-x-4 rounded-[var(--radius-control)] border border-[oklch(var(--shell-divider))] px-4 py-3";

/**
 * Settings › Notifications: OS notifications in this browser when a Session
 * the person is not looking at asks for input, fails or finishes, or a
 * machine reports pressure while the tab is out of sight. The tab's title
 * counts the same items.
 */
export const NotificationsSection = () => {
  const { on, permission, toggle } = useNotifyChoice();
  const requested = useSyncExternalStore(
    noSubscription,
    () => runInBrowser(readPermissionRequested),
    offFirst,
  );
  const undecided = permission === "default" && requested;
  const blocked =
    permission === "denied" || permission === "unsupported" || undecided;
  // A blocked browser still lets the person turn notifications off.
  const locked = blocked && !on;
  return (
    <div className="space-y-3 text-[length:var(--shell-fs-row)]">
      <div className={ROW}>
        <div className="min-w-0">
          <p className="font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))]">
            Notifications in this browser
          </p>
          <p className="text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]">
            When a Session you are not looking at asks for input, fails or
            finishes, or a machine reports pressure while this tab is out of
            sight.{" "}
            {undecided
              ? "Allow notifications in the browser's site settings, then turn them on here."
              : STATE_WORDS[permission]}
          </p>
        </div>
        <button
          aria-checked={on}
          aria-label="Notifications in this browser"
          className={`relative h-5 w-9 shrink-0 rounded-full outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] disabled:opacity-50 ${on ? "bg-[oklch(var(--shell-text-primary))]" : "bg-[oklch(var(--shell-divider))]"}`}
          disabled={locked}
          onClick={() => {
            toggle(!on);
          }}
          role="switch"
          type="button"
        >
          <span
            aria-hidden="true"
            className={`absolute top-0.5 size-4 rounded-full bg-[oklch(var(--shell-canvas))] transition-[left] ${on ? "left-[1.125rem]" : "left-0.5"}`}
          />
        </button>
      </div>
      <p className="text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-muted))]">
        The tab&apos;s title counts what waits on you, like “(3) Maia”. These
        choices stay in this browser.
      </p>
    </div>
  );
};

/**
 * The bell's one-time offer: turn on OS notifications, or not now. It asks
 * the browser from the person's click alone, and never shows again in this
 * browser once answered (here or in Settings).
 */
export const BellOffer = () => {
  const open = useSyncExternalStore(
    noSubscription,
    () => runInBrowser(readOffer),
    () => false,
  );
  const { on, permission, toggle } = useNotifyChoice();
  const [closed, setClosed] = useState(false);
  if (!open || closed || on || permission !== "default") return null;
  const close = () => {
    runInBrowser(closeOffer);
    setClosed(true);
  };
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-[oklch(var(--shell-divider))] px-3 py-2 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]">
      <span className="min-w-0 flex-1">
        Get notifications about Sessions and machines?
      </span>
      <button
        className="rounded-[var(--radius-control)] px-1.5 py-0.5 font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))] outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]"
        onClick={() => {
          toggle(true);
          setClosed(true);
        }}
        type="button"
      >
        Turn on
      </button>
      <button
        className="rounded-[var(--radius-control)] px-1.5 py-0.5 outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]"
        onClick={close}
        type="button"
      >
        Not now
      </button>
    </div>
  );
};

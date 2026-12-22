import { Context, Effect, Layer, Queue, Stream } from "effect";
import type { KeyValueStore } from "effect/persistence";

import { readKey, writeKey } from "../../../browser-store";

/**
 * Whether this browser may show an OS notification: the person allowed it,
 * refused it, has had no question yet, or the browser has no notifications.
 */
export type Permission = "default" | "denied" | "granted" | "unsupported";

/** One OS notification: what it says, and a tag so a newer one about the same Session replaces it. */
export type Notice = {
  readonly body: string;
  readonly tag: string;
  readonly title: string;
};

/**
 * The browser's OS notifications and its tab: the one place the attention
 * views touch the Notification API, `document.title`, the window's focus and
 * visibility. Asking for permission must come from a person's gesture.
 */
export class Notifier extends Context.Service<
  Notifier,
  {
    /** Whether the tab is out of the person's sight: hidden or not focused. */
    readonly away: Effect.Effect<boolean>;
    readonly hidden: Effect.Effect<boolean>;
    readonly permission: Effect.Effect<Permission>;
    /** Asks the person; call it from a click alone. */
    readonly request: Effect.Effect<Permission>;
    readonly setTitle: (title: string) => Effect.Effect<void>;
    /** Shows a notice; a click brings this tab forward and runs `onClick`. */
    readonly show: (notice: Notice, onClick: () => void) => Effect.Effect<void>;
    readonly title: Effect.Effect<string>;
    /** Each time the page's title changes: a page sets its own on every navigation. */
    readonly titleChanges: Stream.Stream<string>;
  }
>()("@maiaos/web/Notifier") {}

const permissionNow = (): Permission =>
  typeof Notification === "undefined" ? "unsupported" : Notification.permission;

const requestNow: Effect.Effect<Permission> =
  typeof Notification === "undefined"
    ? Effect.succeed("unsupported")
    : Effect.tryPromise(() => Notification.requestPermission()).pipe(
        Effect.orElseSucceed(permissionNow),
      );

const showNow = ({ body, tag, title }: Notice, onClick: () => void) =>
  Effect.sync(() => {
    if (permissionNow() !== "granted") return;
    const shown = new Notification(title, { body, tag });
    shown.addEventListener("click", () => {
      window.focus();
      shown.close();
      onClick();
    });
  }).pipe(Effect.ignore);

/** The page's title each time it changes, watched on the document head. */
const titleChangesNow = Stream.callback<string>((queue) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const observer = new MutationObserver(() => {
        Queue.offerUnsafe(queue, document.title);
      });
      observer.observe(document.head, {
        characterData: true,
        childList: true,
        subtree: true,
      });
      return observer;
    }),
    (observer) =>
      Effect.sync(() => {
        observer.disconnect();
      }),
  ),
);

/** The browser's notifications and tab; its Promise and callbacks stay inside this layer. */
export const browserNotifier = Layer.sync(Notifier, () => ({
  away: Effect.sync(
    () => document.visibilityState === "hidden" || !document.hasFocus(),
  ),
  hidden: Effect.sync(() => document.visibilityState === "hidden"),
  permission: Effect.sync(permissionNow),
  request: requestNow,
  setTitle: (title: string) =>
    Effect.sync(() => {
      if (document.title !== title) document.title = title;
    }),
  show: showNow,
  title: Effect.sync(() => document.title),
  titleChanges: titleChangesNow,
}));

/** Where this browser keeps whether the person turned OS notifications on. */
export const NOTIFY_KEY = "maia.attention.notify";

/** Where this browser keeps that the bell already offered notifications once. */
export const OFFERED_KEY = "maia.attention.offered";
const REQUESTED_KEY = "maia.attention.permission-requested";
export const readPermissionRequested = Effect.map(
  readKey(REQUESTED_KEY),
  (value) => value === "yes",
);

/** Whether the person turned OS notifications on in this browser; off until they do. */
export const readNotifyOn: Effect.Effect<
  boolean,
  never,
  KeyValueStore.KeyValueStore
> = Effect.map(readKey(NOTIFY_KEY), (value) => value === "on");

/**
 * Turns OS notifications on or off for this browser. On asks the browser's
 * permission first (the person's click calls it) and stays off when the
 * browser refuses; the answer is the permission it got.
 */
export const setNotifyOn = (on: boolean) =>
  Effect.gen(function* () {
    const notifier = yield* Notifier;
    if (!on) {
      yield* writeKey(NOTIFY_KEY, "off");
      return yield* notifier.permission;
    }
    let permission = yield* notifier.permission;
    if (permission === "default" && !(yield* readPermissionRequested)) {
      yield* writeKey(REQUESTED_KEY, "yes");
      permission = yield* notifier.request;
    }
    yield* writeKey(NOTIFY_KEY, permission === "granted" ? "on" : "off");
    yield* writeKey(OFFERED_KEY, "yes");
    return permission;
  });

/** Whether the bell still offers notifications: never offered, nor answered in Settings. */
export const readOffer: Effect.Effect<
  boolean,
  never,
  KeyValueStore.KeyValueStore
> = Effect.map(readKey(OFFERED_KEY), (value) => value !== "yes");

/** The bell's offer closes for good in this browser. */
export const closeOffer = writeKey(OFFERED_KEY, "yes");

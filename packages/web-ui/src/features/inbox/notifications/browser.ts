import { Context, Effect, Layer } from "effect";

import { launchEffect } from "../../../host/index.js";

/** What the browser says of notifications: its permission, or that it has no Notification API. */
export type BrowserPermission = "unsupported" | NotificationPermission;

/** The one title of every notification: a request waits, and nothing about it. */
export const NOTICE_TITLE = "A request waits in the Inbox";

/**
 * The notification of one request. It carries the request's identifier and no
 * text of the request: not its command, its question, its Session or who asked.
 * The identifier is the `tag`, so every tab of the panel shows one notification
 * for it, and the `data`, so a click knows which request to open.
 */
export const noticeOf = (
  approvalId: string,
): { readonly options: NotificationOptions; readonly title: string } => ({
  options: { data: { approvalId }, tag: approvalId },
  title: NOTICE_TITLE,
});

/** What the browser's notification service does for the panel. */
export type BrowserNotificationsService = {
  /** The browser's permission now. */
  readonly permission: Effect.Effect<BrowserPermission>;
  /**
   * Asks the person for permission and answers what they chose. A browser
   * takes the question from a click and from nothing else, so a click runs it.
   */
  readonly request: Effect.Effect<BrowserPermission>;
  /**
   * Shows the notification of one request when the person allowed
   * notifications. `onOpen` runs when they click it, after the panel's window
   * took focus.
   */
  readonly show: (
    approvalId: string,
    onOpen: () => void,
  ) => Effect.Effect<void>;
};

export class BrowserNotifications extends Context.Service<
  BrowserNotifications,
  BrowserNotificationsService
>()("maia/web-ui/BrowserNotifications") {}

/** What the panel uses of a shown notification. */
type ShownNotification = {
  addEventListener: (type: "click", listener: () => void) => void;
  close: () => void;
};

/** What the panel uses of the browser's `Notification`. */
export type NotificationApi = {
  new (title: string, options: NotificationOptions): ShownNotification;
  readonly permission: NotificationPermission;
  readonly requestPermission: () => Promise<NotificationPermission>;
};

/** The browser the panel runs in. `api` is absent when the browser has no Notification API. */
export type BrowserEnvironment = {
  readonly api?: NotificationApi;
  /** Brings the panel's window to the front. */
  readonly focus: () => void;
};

const show =
  ({ api, focus }: BrowserEnvironment): BrowserNotificationsService["show"] =>
  (approvalId, onOpen) =>
    Effect.try({
      catch: () => "refused",
      try: () => {
        if (api?.permission !== "granted") return;
        const { options, title } = noticeOf(approvalId);
        const shown = new api(title, options);
        shown.addEventListener("click", () => {
          focus();
          shown.close();
          onOpen();
        });
      },
    }).pipe(Effect.ignore);

/**
 * The adapter over the browser's Notification API: the one place that holds a
 * `Promise` or a DOM listener of it, lifted into Effect at once. A browser
 * that refuses a notification (an Android browser throws at the constructor)
 * shows none and fails nothing.
 */
export const makeBrowserNotifications = (
  environment: BrowserEnvironment,
): BrowserNotificationsService => {
  const { api } = environment;
  const permission = Effect.sync(
    (): BrowserPermission => api?.permission ?? "unsupported",
  );
  return {
    permission,
    request:
      api === undefined
        ? permission
        : Effect.tryPromise({
            catch: () => "refused",
            try: () => api.requestPermission(),
          }).pipe(Effect.ignore, Effect.andThen(permission)),
    show: show(environment),
  };
};

/** The browser's own notifications, read when the layer builds. */
export const browserNotificationsLayer = Layer.sync(BrowserNotifications, () =>
  makeBrowserNotifications({
    ...(typeof Notification === "undefined" ? {} : { api: Notification }),
    focus: () => {
      window.focus();
    },
  }),
);

/** Starts a program of the panel's notifications on the browser's own, and returns the function that interrupts it. */
export const launchBrowser = (
  program: Effect.Effect<void, never, BrowserNotifications>,
): (() => void) =>
  launchEffect(Effect.provide(program, browserNotificationsLayer));

/** The browser's permission now. */
export const permissionNow: Effect.Effect<
  BrowserPermission,
  never,
  BrowserNotifications
> = Effect.flatMap(
  Effect.service(BrowserNotifications),
  (browser) => browser.permission,
);

/** Asks the person for permission; a click runs it. */
export const askPermission: Effect.Effect<
  BrowserPermission,
  never,
  BrowserNotifications
> = Effect.flatMap(
  Effect.service(BrowserNotifications),
  (browser) => browser.request,
);

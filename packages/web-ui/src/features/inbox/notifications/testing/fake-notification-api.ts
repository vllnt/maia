import type { NotificationApi } from "../browser.js";

/** A notification the page showed, as the browser received it. */
export type ShownRecord = {
  readonly options: NotificationOptions;
  readonly title: string;
};

/** What the stand-in browser gets wrong: it throws at the constructor, as an Android browser does, or fails the permission request. */
export type BrowserFault = {
  readonly refusesConstructor?: true;
  readonly refusesRequest?: true;
};

/** What the stand-in browser keeps and records. */
type Kept = {
  closed: number;
  readonly listeners: (() => void)[];
  permission: NotificationPermission;
  requests: number;
  readonly shown: ShownRecord[];
};

const notificationClass = (
  kept: Kept,
  choice: NotificationPermission,
  fault: BrowserFault,
): NotificationApi =>
  class {
    static get permission(): NotificationPermission {
      return kept.permission;
    }
    static requestPermission(): Promise<NotificationPermission> {
      kept.requests += 1;
      if (fault.refusesRequest === true)
        return Promise.reject(new Error("The browser refused the request."));
      kept.permission = choice;
      return Promise.resolve(choice);
    }
    constructor(title: string, options: NotificationOptions) {
      if (fault.refusesConstructor === true)
        throw new TypeError("Illegal constructor");
      kept.shown.push({ options, title });
    }
    addEventListener(_type: "click", listener: () => void): void {
      kept.listeners.push(listener);
    }
    close(): void {
      kept.closed += 1;
    }
  };

/**
 * A stand-in for the browser's `Notification`. It holds a permission, answers
 * a request with the person's `choice` and keeps it, and records each
 * notification shown. `click(index)` runs the click listener of the
 * notification shown at that index, as a person's click does.
 */
export const fakeNotificationApi = (
  permission: NotificationPermission,
  choice: NotificationPermission = "granted",
  fault: BrowserFault = {},
) => {
  const kept: Kept = {
    closed: 0,
    listeners: [],
    permission,
    requests: 0,
    shown: [],
  };
  return {
    api: notificationClass(kept, choice, fault),
    click: (index: number) => {
      kept.listeners[index]?.();
    },
    kept,
    shown: kept.shown,
  };
};

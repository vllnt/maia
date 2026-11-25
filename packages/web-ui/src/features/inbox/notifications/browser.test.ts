import { Effect, Layer } from "effect";
import { describe, expect, it, vi } from "vitest";

import {
  askPermission,
  BrowserNotifications,
  browserNotificationsLayer,
  makeBrowserNotifications,
  NOTICE_TITLE,
  noticeOf,
  type NotificationApi,
  permissionNow,
} from "./browser.js";
import { fakeNotificationApi } from "./testing/fake-notification-api.js";

/** Runs a program on the adapter over a stand-in browser; `api` is absent for a browser with no Notification API. */
const onBrowser = <TValue>(
  program: Effect.Effect<TValue, never, BrowserNotifications>,
  api?: NotificationApi,
  focus: () => void = vi.fn(),
) =>
  Effect.runPromise(
    Effect.provide(
      program,
      Layer.succeed(
        BrowserNotifications,
        makeBrowserNotifications({
          ...(api === undefined ? {} : { api }),
          focus,
        }),
      ),
    ),
  );

const show = (approvalId: string, onOpen: () => void = vi.fn()) =>
  Effect.flatMap(Effect.service(BrowserNotifications), (browser) =>
    browser.show(approvalId, onOpen),
  );

describe("the notice of a request", () => {
  it("carries the identifier as its tag and its data, under one fixed title, and no body", () => {
    expect(noticeOf("approval_abc")).toEqual({
      options: { data: { approvalId: "approval_abc" }, tag: "approval_abc" },
      title: NOTICE_TITLE,
    });
    expect(NOTICE_TITLE).toBe("A request waits in the Inbox");
    expect(noticeOf("approval_abc").options).not.toHaveProperty("body");
  });
});

describe("the browser's permission", () => {
  it.each(["default", "denied", "granted"] as const)(
    "reads %s from the browser",
    async (permission) => {
      const { api } = fakeNotificationApi(permission);
      expect(await onBrowser(permissionNow, api)).toBe(permission);
    },
  );

  it("is unsupported in a browser with no Notification API, whether read or asked", async () => {
    expect(await onBrowser(permissionNow)).toBe("unsupported");
    expect(await onBrowser(askPermission)).toBe("unsupported");
  });

  it("is unsupported where the page has no Notification global, as the browser layer reads it", async () => {
    expect(
      await Effect.runPromise(
        Effect.provide(permissionNow, browserNotificationsLayer),
      ),
    ).toBe("unsupported");
  });

  it.each(["granted", "denied", "default"] as const)(
    "is what the person chose after a request: %s",
    async (choice) => {
      const { api, kept } = fakeNotificationApi("default", choice);
      expect(await onBrowser(askPermission, api)).toBe(choice);
      expect(kept.requests).toBe(1);
    },
  );

  it("stays what it was when the browser fails the request", async () => {
    const { api } = fakeNotificationApi("default", "granted", {
      refusesRequest: true,
    });
    expect(await onBrowser(askPermission, api)).toBe("default");
  });
});

describe("showing the notification of a request", () => {
  it("shows one notification with the identifier and nothing else when the person allowed them", async () => {
    const { api, shown } = fakeNotificationApi("granted");
    await onBrowser(show("approval_abc"), api);
    expect(shown).toEqual([
      {
        options: { data: { approvalId: "approval_abc" }, tag: "approval_abc" },
        title: "A request waits in the Inbox",
      },
    ]);
  });

  it.each(["default", "denied"] as const)(
    "shows none while the permission is %s",
    async (permission) => {
      const { api, shown } = fakeNotificationApi(permission);
      await onBrowser(show("approval_abc"), api);
      expect(shown).toEqual([]);
    },
  );

  it("shows none, and fails nothing, in a browser with no Notification API", async () => {
    await expect(onBrowser(show("approval_abc"))).resolves.toBeUndefined();
  });

  it("fails nothing when the browser refuses the constructor", async () => {
    const { api, shown } = fakeNotificationApi("granted", "granted", {
      refusesConstructor: true,
    });
    await expect(onBrowser(show("approval_abc"), api)).resolves.toBeUndefined();
    expect(shown).toEqual([]);
  });

  it("focuses the window, closes the notification and opens the request when the person clicks it", async () => {
    const { api, click, kept } = fakeNotificationApi("granted");
    const calls: string[] = [];
    await onBrowser(
      show("approval_abc", () => {
        calls.push("open");
      }),
      api,
      () => {
        calls.push("focus");
      },
    );
    expect(calls).toEqual([]);
    click(0);
    expect(calls).toEqual(["focus", "open"]);
    expect(kept.closed).toBe(1);
  });
});

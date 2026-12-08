import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  ConnectionNotice,
  linkNoticeOf,
  nextTryTime,
} from "./connection-banner";

const NEXT_AT = Date.UTC(2026, 11, 7, 10, 0, 5);

/** A Retry now that does nothing: the markup alone is under test. */
const retry = vi.fn();

describe("the words of the connection banner", () => {
  it("say nothing while connected", () => {
    expect(linkNoticeOf({ kind: "connected" }, "studio")).toBeUndefined();
  });

  it("name the machine, the reason, the attempt and the next try while it reconnects", () => {
    expect(
      linkNoticeOf(
        {
          attempt: 3,
          kind: "reconnecting",
          nextAt: NEXT_AT,
          reason: "Dropped.",
        },
        "studio",
      ),
    ).toEqual({
      detail: "Dropped.",
      next: { at: NEXT_AT, attempt: 3 },
      retry: true,
      title: "studio is reconnecting",
    });
  });

  it("say the machine is offline, with the reason and a retry", () => {
    expect(
      linkNoticeOf({ kind: "offline", reason: "No answer." }, "studio"),
    ).toEqual({
      detail: "No answer.",
      retry: true,
      title: "studio is offline",
    });
  });

  it("send the person to sign in again once the sign-in expired, with no retry", () => {
    expect(linkNoticeOf({ kind: "authExpired" }, "studio")).toEqual({
      detail: "The Node ended this sign-in. Sign in again to keep working.",
      retry: false,
      title: "Your sign-in to studio expired",
    });
  });
});

describe("the connection banner", () => {
  const reconnecting = linkNoticeOf(
    { attempt: 3, kind: "reconnecting", nextAt: NEXT_AT, reason: "Dropped." },
    "studio",
  );

  it("shows the title, the reason, the attempt with the next try time, and Retry now", () => {
    if (reconnecting === undefined) throw new Error("Expected a notice.");
    const markup = renderToStaticMarkup(
      <ConnectionNotice notice={reconnecting} onRetry={retry} />,
    );
    expect(markup).toContain("studio is reconnecting");
    expect(markup).toContain("Dropped.");
    expect(markup).toContain(
      `Attempt 3, next try at <time dateTime="2026-12-07T10:00:05.000Z">${nextTryTime.format(NEXT_AT)}</time>`,
    );
    expect(markup).toContain(">Retry now</button>");
  });

  it("offers no Retry now without a retry, nor once the sign-in expired", () => {
    if (reconnecting === undefined) throw new Error("Expected a notice.");
    expect(
      renderToStaticMarkup(<ConnectionNotice notice={reconnecting} />),
    ).not.toContain("Retry now");
    const expired = linkNoticeOf({ kind: "authExpired" }, "studio");
    if (expired === undefined) throw new Error("Expected a notice.");
    const markup = renderToStaticMarkup(
      <ConnectionNotice notice={expired} onRetry={retry} />,
    );
    expect(markup).toContain("Sign in again");
    expect(markup).not.toContain("Retry now");
  });
});

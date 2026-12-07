import { isValidElement, type ReactElement } from "react";

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DockHost } from "../dock";

import type { SessionTabReading } from "./model";
import { SessionPane } from "./pane";
import { type SessionTabRead, SessionTabReaderProvider } from "./slot";

const NOW = Date.parse("2026-12-06T12:00:00.000Z");

/** Session A's reading: its branch alone, so its markup names it. */
const READING_A: SessionTabReading = {
  git: {
    baseRef: "main",
    branch: "maia/session-a",
    changedFiles: 0,
    dirty: false,
    headRevision: "a".repeat(40),
    method: "session.git.status",
    observedAt: "2026-12-06T11:59:00.000Z",
    sessionId: "session_a",
  },
  now: NOW,
};

/** A reader that, like a live source, holds what it read for the life of one mount: A has a reading, B none yet. */
const reader = (sessionId: string): SessionTabRead =>
  sessionId === "session_a"
    ? { status: "ready", value: READING_A }
    : { status: "loading" };

const markupOf = (sessionId: string) =>
  renderToStaticMarkup(
    <DockHost>
      <SessionTabReaderProvider reader={reader}>
        <SessionPane sessionId={sessionId} />
      </SessionTabReaderProvider>
    </DockHost>,
  );

const mountOf = (sessionId: string): ReactElement => {
  const element = SessionPane({ sessionId });
  if (!isValidElement(element)) throw new TypeError("No element.");
  return element;
};

describe("the Session tab follows the focused Session", () => {
  it("mounts each Session afresh, so nothing held for A shows under B", () => {
    const [a, b] = [mountOf("session_a"), mountOf("session_b")];
    // React keeps a mount, with the state and reads it holds, for the same type and key alone.
    expect(a.type).toBe(b.type);
    expect(a.key).toBe("session_a");
    expect(b.key).toBe("session_b");
  });

  it("shows A's reading under A, and loading under B until B's arrives", () => {
    expect(markupOf("session_a")).toContain("maia/session-a");
    const underB = markupOf("session_b");
    expect(underB).toContain("Reading the Session…");
    expect(underB).not.toContain("maia/session-a");
  });

  it("names the earlier sub-sessions' list as the toggle's, closed until asked", () => {
    const markup = markupOf("session_a").replace("maia/session-a", "");
    expect(markup).not.toContain("earlier");
    const withChildren = renderToStaticMarkup(
      <DockHost>
        <SessionTabReaderProvider
          reader={() => ({
            status: "ready",
            value: {
              children: {
                earlier: [
                  {
                    createdAt: "2026-12-06T11:00:00.000Z",
                    id: "child_old",
                    projectId: "project_one",
                    revision: "1",
                    schemaVersion: 4,
                    state: "stopped",
                    updatedAt: "2026-12-06T11:00:00.000Z",
                    workspaceId: "workspace_one",
                    workspaceRevision: "1",
                  },
                ],
                more: false,
                running: [],
              },
              now: NOW,
            },
          })}
        >
          <SessionPane sessionId="session_a" />
        </SessionTabReaderProvider>
      </DockHost>,
    );
    const toggle =
      /<button aria-controls="([^"]+)" aria-expanded="false"[^>]*>1 earlier<\/button>/u.exec(
        withChildren,
      );
    expect(toggle).not.toBeNull();
    expect(withChildren).toContain(`<div hidden="" id="${toggle?.[1] ?? ""}">`);
  });
});

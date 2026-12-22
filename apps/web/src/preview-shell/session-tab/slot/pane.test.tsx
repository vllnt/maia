import { isValidElement, type ReactElement } from "react";

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DockHost } from "../../dock";
import type { ChangeFlow } from "../../node-flow";
import type { FlowState } from "../../skills";
import type { SessionTabReading } from "../model";

import { SessionPane } from "./pane";
import { sessionShip, ShipButton, type ShipRequest } from "./ship";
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

describe("the Session tab Node section", () => {
  it("lists related runner Nodes with distinct identity inside the Node section", () => {
    const withRemote = renderToStaticMarkup(
      <DockHost>
        <SessionTabReaderProvider
          reader={() => ({
            status: "ready",
            value: {
              now: NOW,
              placement: {
                capacity: { activeSessions: 2, maximumActiveSessions: 8 },
              },
              remoteChildren: [
                {
                  linkedAt: "2026-12-06T11:50:00.000Z",
                  node: "gpu-runner-01",
                  sessionId: "session_remote_1",
                  state: "linked",
                },
              ],
            },
          })}
        >
          <SessionPane sessionId="session_a" />
        </SessionTabReaderProvider>
      </DockHost>,
    );
    expect(withRemote).toContain("Related nodes");
    expect(withRemote).toContain("gpu-runner-01");
    expect(withRemote).toContain("Runner");
    expect(withRemote).not.toContain("resources");
  });
});

const NOTHING = () => {
  // A fixed step: the markup shows it, and no press moves it.
};

/** A Ship flow fixed at one step, so the markup shows what the Branch section offers there. */
const shipAt =
  (state: FlowState, asked: ShipRequest[] = []) =>
  (): ChangeFlow<ShipRequest> => ({
    ask: (request) => {
      asked.push(request);
    },
    onAsk: NOTHING,
    onCancel: NOTHING,
    onConfirm: NOTHING,
    state,
  });

const shipMarkupOf = (state: FlowState) =>
  renderToStaticMarkup(
    <DockHost>
      <SessionTabReaderProvider reader={reader}>
        <sessionShip.Provider hook={shipAt(state)}>
          <SessionPane sessionId="session_a" />
        </sessionShip.Provider>
      </SessionTabReaderProvider>
    </DockHost>,
  );

describe("the Session tab's Ship action", () => {
  it("offers Ship beside a coding Session's branch, and none where the Session has no branch", () => {
    expect(shipMarkupOf({ step: "idle" })).toMatch(
      /<button[^>]*type="button"[^>]*>Ship<\/button>/u,
    );
    expect(markupOf("session_b")).not.toContain(">Ship<");
  });

  it("holds the button while the Node previews or ships, so one press sends one request", () => {
    const previewing = shipMarkupOf({ step: "previewing" });
    expect(previewing).toMatch(
      /<button[^>]*disabled=""[^>]*>Asking the Node…<\/button>/u,
    );
    expect(shipMarkupOf({ step: "confirming" })).toContain("Shipping…");
  });

  it("shows the Node's receipt, or its refusal as an alert under the branch", () => {
    expect(
      shipMarkupOf({ step: "done", text: "Shipped: pull request #7 created." }),
    ).toContain("Shipped: pull request #7 created.");
    const refused = shipMarkupOf({
      step: "failed",
      text: "The Session's branch is the repository's default branch; ship from a Session branch.",
    });
    expect(refused).toContain('role="alert"');
    expect(refused).toContain("default branch");
  });

  it("asks the Node for the shown Session's ship, never another's", () => {
    const asked: ShipRequest[] = [];
    const flow = shipAt({ step: "idle" }, asked)();
    const button = ShipButton({ className: "", flow, sessionId: "session_a" });
    if (!isValidElement<{ onClick: () => void }>(button))
      throw new TypeError("No button.");
    button.props.onClick();
    expect(asked).toEqual([{ sessionId: "session_a" }]);
  });
});

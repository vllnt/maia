import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { HostProvider } from "../../../host/index.js";
import { answerFrom, FIXTURE_NODE } from "../../../testing/fixture-node.js";
import { scriptedReads } from "../../../testing/scripted-reads.js";
import { makeApproval } from "../testing/approval-fixtures.js";

import { InboxScreen } from "./list.js";
import { InboxWatch, useWatch, type Watch, WatchProvider } from "./watch.js";

const host = scriptedReads(answerFrom(FIXTURE_NODE)).host;

const Probe = () => {
  const { requested, state } = useWatch();
  return <p>{`${state.status} ${requested?.approvalId ?? "no request"}`}</p>;
};

describe("the Inbox watch", () => {
  it("gives every screen under it one read of the waiting requests, loading first and asking to open nothing", () => {
    expect(
      renderToStaticMarkup(
        <HostProvider value={host}>
          <InboxWatch navigate={vi.fn()}>
            <Probe />
          </InboxWatch>
        </HostProvider>,
      ),
    ).toBe("<p>loading no request</p>");
  });

  it("is a bug to read it outside the watch", () => {
    expect(() => renderToStaticMarkup(<Probe />)).toThrow(
      "Render the Inbox inside <InboxWatch>.",
    );
  });
});

const first = makeApproval(1);
const second = makeApproval(2);

/** The Inbox screen over a watch that listed `first` and `second`, and may hold a request a notification asked to open. */
const inboxHtml = (requested?: Watch["requested"]) =>
  renderToStaticMarkup(
    <HostProvider value={host}>
      <WatchProvider
        value={{
          refresh: vi.fn(),
          ...(requested === undefined ? {} : { requested }),
          settleRequest: vi.fn(),
          state: {
            status: "ready",
            value: {
              items: [second, first],
              mustRead: [],
              proposals: [],
              truncated: false,
            },
          },
        }}
      >
        <InboxScreen />
      </WatchProvider>
    </HostProvider>,
  );

describe("the Inbox screen over the watch", () => {
  it("lists what the watch read, with no request open", () => {
    const markup = inboxHtml();
    expect(markup).toContain('data-view="list"');
    expect(markup).toContain("pnpm test --filter package-2");
    expect(markup).toContain("Choose a request to read it.");
    expect(markup).not.toContain("aria-current");
  });

  it("opens the request a notification asked for", () => {
    const markup = inboxHtml(first);
    expect(markup).toContain('data-view="detail"');
    expect(markup).toContain("Back to Inbox");
    expect(markup.match(/aria-current="true"/gu)).toHaveLength(1);
    expect(markup.indexOf("aria-current")).toBeGreaterThan(
      markup.indexOf("package-2"),
    );
    expect(markup).not.toContain("Choose a request to read it.");
  });
});

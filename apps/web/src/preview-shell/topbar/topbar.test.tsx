import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { TopBarData } from "./model";
import { TopBar } from "./topbar";

const IGNORE = () => {
  // The render test runs no command.
};

const DATA: TopBarData = {
  node: { name: "studio-node", state: "offline" },
  notifications: [],
  recentSessions: [],
  usage: [],
  user: { handle: "operator", name: "Operator" },
};

const barWith = (data: TopBarData) =>
  renderToStaticMarkup(
    <TopBar
      data={data}
      isMac={false}
      onCommand={IGNORE}
      onSignOut={IGNORE}
      screen={{ kind: "other" }}
      shown={{ bottom: false, panel: false, rail: true }}
      title=""
      workspace={{ currentId: "labs", onSelect: IGNORE, workspaces: [] }}
    />,
  );

describe("the top bar after a sign-out", () => {
  it("says the Node did not confirm it ended the session", () => {
    const bar = barWith({ ...DATA, revocation: "unconfirmed" });
    expect(bar).toContain("Revocation unconfirmed");
    expect(bar).toMatch(/role="status"[^>]*>[^<]*Revocation unconfirmed/u);
  });

  it("says nothing of it when the Node confirmed, or no sign-out ran", () => {
    expect(barWith(DATA)).not.toContain("Revocation unconfirmed");
  });
});

describe("the channel badge beside Maia", () => {
  it("shows Nightly on the Nightly app and Dev on the Dev app", () => {
    expect(barWith({ ...DATA, channel: "nightly" })).toMatch(
      /data-testid="channel-badge"[^>]*>Nightly</u,
    );
    expect(barWith({ ...DATA, channel: "dev" })).toMatch(
      /data-testid="channel-badge"[^>]*>Dev</u,
    );
  });

  it("names a dev Node's branch and short commit after the Dev badge", () => {
    const bar = barWith({
      ...DATA,
      channel: "dev",
      checkout: "wt/fix-login@0123456",
    });
    expect(bar).toMatch(
      /data-testid="channel-badge"[^>]*>Dev<\/span><span[^>]*data-testid="dev-checkout"[^>]*title="wt\/fix-login@0123456"[^>]*><span class="[^"]*truncate[^"]*">wt\/fix-login<\/span><span class="shrink-0">@0123456<\/span>/u,
    );
    expect(barWith({ ...DATA, channel: "dev", checkout: "0123456" })).toMatch(
      /data-testid="dev-checkout"[^>]*><span class="shrink-0">0123456</u,
    );
    expect(barWith({ ...DATA, channel: "dev" })).not.toContain("dev-checkout");
  });

  it("shows nothing on Stable, named or not", () => {
    expect(barWith(DATA)).not.toContain("channel-badge");
    expect(barWith({ ...DATA, channel: "stable" })).not.toContain(
      "channel-badge",
    );
  });
});

describe("the Maia menu", () => {
  it("opens on the 16-pixel Maia mark, hidden beside the name", () => {
    const trigger = /aria-label="Maia menu"[^>]*>(<svg[^>]*>)/u.exec(
      barWith(DATA),
    )?.[1];
    expect(trigger).toContain('viewBox="0 0 16 16"');
    expect(trigger).toContain('aria-hidden="true"');
    expect(trigger).not.toContain("lucide");
  });
});

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ACCESS_RECORDS } from "../../../testing/settings-access";

import { MembersSection } from "./list";

describe("the Members section", () => {
  const html = renderToStaticMarkup(
    <MembersSection records={ACCESS_RECORDS} />,
  );

  it("says sums up who is in", () => {
    expect(html).not.toContain("Sample data");
    expect(html).toContain("6 people, 1 invited, 1 suspended, 5 Agents");
  });

  it("opens on People, with an Agents tab beside it and an Invite button", () => {
    expect(html).toContain("Noor Haddad");
    expect(html).toContain("Invite people");
    expect(html).toContain("Agents");
  });

  it("gives each person a role they can change, except the sole owner", () => {
    expect(html).toContain('aria-label="Role of Sam Okafor"');
    expect(html).not.toContain('aria-label="Role of Noor Haddad"');
    expect(html).toContain("A Workspace needs one owner.");
  });

  it("offers suspend instead of delete, and provider8 or revoke on an invite", () => {
    expect(html).toContain('aria-label="Suspend Sam Okafor"');
    expect(html).toContain('aria-label="Provider8 dana.kim@example.test"');
    expect(html).toContain('aria-label="Revoke dana.kim@example.test"');
    expect(html).not.toContain("Delete");
  });

  it("keeps the invite and confirm dialogs closed until asked", () => {
    expect(html).not.toContain("Send invite");
    expect(html).not.toContain("Suspend Sam Okafor?");
  });
});

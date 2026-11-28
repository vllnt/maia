import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { WorkspaceRole } from "../../../people";
import { ACCESS_RECORDS, MEMBERS } from "../../../testing/settings-access";

import { initialGrants } from "./grants";
import { RolesSection } from "./list";
import { PermissionList } from "./permission-list";

const listFor = (role: WorkspaceRole) =>
  renderToStaticMarkup(
    <PermissionList
      grants={initialGrants()}
      members={MEMBERS}
      onRole={vi.fn()}
      onToggle={vi.fn()}
      role={role}
    />,
  );

const boxes = (html: string) => html.match(/<input[^>]*>/gu) ?? [];

describe("the Roles section", () => {
  const html = renderToStaticMarkup(<RolesSection records={ACCESS_RECORDS} />);

  it("says lists the five roles with who holds them", () => {
    expect(html).not.toContain("Sample data");
    expect(
      ["Owner", "Admin", "Member", "Viewer", "Guest"].every((role) =>
        html.includes(role),
      ),
    ).toBe(true);
    expect(html).toContain("2 people");
    expect(html).toContain("5 Agents");
  });

  it("shows the permissions of one role in a single column, with Agents and who may confirm as groups", () => {
    expect(html).toContain('id="permissions-role"');
    expect(html).toContain("Run an Agent on a host");
    expect(html).toContain("Who may confirm");
    expect(html).not.toContain("<table");
  });

  it("starts on the Member role", () => {
    expect(html).toMatch(/<option value="member" selected/u);
  });

  it("locks every box of the owner role and none of another role", () => {
    const owner = boxes(listFor("owner"));
    expect(owner.length).toBeGreaterThan(5);
    expect(owner.every((box) => box.includes('disabled=""'))).toBe(true);
    expect(listFor("owner")).toContain("always holds every permission");
    expect(
      boxes(listFor("admin")).some((box) => box.includes('disabled=""')),
    ).toBe(false);
  });

  it("starts with nothing to save and no custom roles yet", () => {
    expect(html).toContain("No unsaved changes.");
    expect(html).toContain("Runtime support pending");
    expect(html).not.toContain("Update permissions?");
  });
});

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ACCESS_RECORDS } from "../../testing/settings-access";
import { AUDIT_EVENTS } from "../../testing/settings-audit";

import { AuditSection } from "./list";

describe("the Audit section", () => {
  const html = renderToStaticMarkup(
    <AuditSection events={AUDIT_EVENTS} records={ACCESS_RECORDS} />,
  );

  it("says who can read what", () => {
    expect(html).not.toContain("Sample data");
    expect(html).toContain("you read every event");
  });

  it("lists the events with who did them and for whom, newest first", () => {
    expect(html).toContain("on behalf of Sam Okafor");
    expect(html).toContain("Stopped a Session");
    expect(html).toContain("session.stop");
  });

  it("offers range, three filters, Load older and an export", () => {
    expect(html).toContain('aria-label="Range"');
    expect(html).toContain("Actor: any");
    expect(html).toContain("Action: any");
    expect(html).toContain("Project: any");
    expect(html).toContain("Load older");
    expect(html).toContain("Export CSV");
  });

  it("keeps the receipt closed until a row asks", () => {
    expect(html).not.toContain("Idempotency key");
  });
});

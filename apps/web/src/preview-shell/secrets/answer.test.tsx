import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { SecretEntry, SecretState } from ".";
import { SecretAnswer, SecretAsks, SecretEntryProvider } from ".";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const entryIn = (state: SecretState) => (): SecretEntry => ({
  reset: ignore,
  set: ignore,
  state,
});

const withEntry = (state: SecretState, name = "API_TOKEN") =>
  renderToStaticMarkup(
    <SecretEntryProvider hook={entryIn(state)}>
      <SecretAnswer name={name} />
    </SecretEntryProvider>,
  );

describe("the answer to a Session's request for a secret", () => {
  it("names the exact CLI command where this page may not take the value", () => {
    const html = renderToStaticMarkup(<SecretAnswer name="API_TOKEN" />);
    expect(html).toContain("Answer this in the Maia app or with");
    expect(html).toContain(
      "maia secret set API_TOKEN --origin &lt;https origin&gt;",
    );
    expect(html).not.toContain("<input");
  });

  it("takes the value in a masked field that holds none, in the Desktop app", () => {
    const html = withEntry({ status: "idle" });
    expect(html).toContain('aria-label="Set the secret API_TOKEN"');
    const masked = /<input[^>]*type="password"[^>]*>/u.exec(html)?.[0] ?? "";
    expect(masked).toContain('autoComplete="off"');
    expect(masked).not.toContain("value=");
    expect(html).toContain('name="origin"');
    expect(html).toContain(">Set the secret<");
    expect(html).not.toContain("maia secret set");
  });

  it("shows the Node's receipt, as the CLI prints it, once set", () => {
    const html = withEntry({
      status: "done",
      value: { delivery: "new", name: "API_TOKEN", receiptId: "receipt_01" },
    });
    expect(html).toContain("API_TOKEN set. Receipt receipt_01 (new).");
    expect(html).not.toContain("<input");
  });

  it("keeps the form and says why when the Node refused", () => {
    const html = withEntry({
      status: "failed",
      text: "API_TOKEN already holds a value.",
    });
    expect(html).toContain('role="alert"');
    expect(html).toContain("API_TOKEN already holds a value.");
    expect(html).toContain('type="password"');
  });

  it("lists each secret a Session asks for under its header, and nothing when none", () => {
    expect(renderToStaticMarkup(<SecretAsks />)).toBe("");
    const html = renderToStaticMarkup(
      <SecretAsks names={["API_TOKEN", "DEPLOY_KEY"]} />,
    );
    expect(html).toContain('aria-label="Secrets this Session asks for"');
    expect(html).toContain("API_TOKEN");
    expect(html).toContain("maia secret set DEPLOY_KEY");
  });
});

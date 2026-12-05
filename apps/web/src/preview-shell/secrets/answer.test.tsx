import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { SecretEntry, SecretState } from ".";
import { SecretAnswer, SecretAsks, SecretEntryProvider } from ".";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const entryIn =
  (state: SecretState, name = "API_TOKEN") =>
  (): SecretEntry => ({
    name,
    reset: ignore,
    set: ignore,
    state,
  });

const withEntry = (state: SecretState, asked = "API_TOKEN", setFor = asked) =>
  renderToStaticMarkup(
    <SecretEntryProvider hook={entryIn(state, setFor)}>
      <SecretAnswer name={asked} />
    </SecretEntryProvider>,
  );

const DONE: SecretState = {
  status: "done",
  value: { delivery: "new", name: "API_TOKEN", receiptId: "receipt_01" },
};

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
    expect(masked).toContain('autoComplete="new-password"');
    expect(masked).not.toContain("value=");
    // A submit the page did not handle carries no value; the browser cuts none short.
    expect(masked).not.toContain("name=");
    expect(masked).not.toContain("maxLength");
    expect(html).toContain("One line, up to 2,048 characters.");
    expect(html).toContain('name="origin"');
    expect(html).toContain(">Set the secret<");
    expect(html).not.toContain("maia secret set API_TOKEN");
  });

  it("shows the Node's receipt, as the CLI prints it, apart from the request once set", () => {
    const html = withEntry(DONE);
    expect(html).toContain("API_TOKEN is set.");
    expect(html).not.toContain("<input");
    // The receipt stands outside the form: the request leaves once the Node settles it.
    const receipt = renderToStaticMarkup(
      <SecretEntryProvider hook={entryIn(DONE)}>{null}</SecretEntryProvider>,
    );
    expect(receipt).toContain("API_TOKEN set. Receipt receipt_01 (new).");
    expect(receipt).toContain(">Dismiss<");
  });

  it("leaves another request's form as it was when one secret is set", () => {
    const html = withEntry(DONE, "DEPLOY_KEY", "API_TOKEN");
    expect(html).toContain('aria-label="Set the secret DEPLOY_KEY"');
    expect(html).not.toContain("DEPLOY_KEY is set.");
  });

  it("keeps the form and says why when the Node refused", () => {
    const html = withEntry({
      status: "failed",
      text: "API_TOKEN already holds a value.",
    });
    expect(html).toContain('role="alert"');
    expect(html).toContain("API_TOKEN already holds a value.");
    expect(html).toContain('type="password"');
    expect(html).toContain(
      "maia secret set API_TOKEN --origin &lt;https origin&gt;",
    );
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

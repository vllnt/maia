import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { failureText, failureTitle, UpdatesBody } from "./body";
import { Restarting, RESTARTING_TITLE } from "./restarting";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

describe("the page body", () => {
  const body = (view: Parameters<typeof UpdatesBody>[0]["view"]) =>
    renderToStaticMarkup(<UpdatesBody onChanged={ignore} view={view} />);

  it("says Node restarting, as a status and not an error, while the Node does not answer", () => {
    const markup = body({ status: "restarting" });
    expect(markup).toContain(RESTARTING_TITLE);
    expect(markup).toContain('role="status"');
    expect(markup).not.toContain('role="alert"');
    expect(renderToStaticMarkup(<Restarting />)).toContain("Node restarting");
  });

  it("marks the page busy while it loads", () => {
    expect(body({ status: "loading" })).toContain('aria-busy="true"');
  });

  it("shows a refusal of the session in the Node's words, as an alert", () => {
    const markup = body({
      failure: { kind: "denied", text: "The reader role may not do this." },
      status: "failed",
    });
    expect(markup).toContain('role="alert"');
    expect(markup).toContain("Updates are not available to this session");
    expect(markup).toContain("The reader role may not do this.");
  });

  it("shows the plain failure after the retries ran out", () => {
    const markup = body({ failure: { kind: "unreachable" }, status: "failed" });
    expect(markup).toContain(failureText({ kind: "unreachable" }));
    expect(failureTitle({ kind: "unreachable" })).toBe(
      "Updates are not available",
    );
    expect(markup).not.toContain(RESTARTING_TITLE);
  });
});

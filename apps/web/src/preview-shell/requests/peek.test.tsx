import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { RequestBookProvider } from "./book";
import { lineOfPeek, RequestPeekCard } from "./peek";

const ignore = () => {
  // The markup alone is under test.
};

describe("RequestPeekCard", () => {
  it("sends the person to the Session where the page cannot read the request, and points a plan at the next message", () => {
    expect(
      renderToStaticMarkup(<RequestPeekCard wait={{ kind: "question" }} />),
    ).toContain("Open the Session to answer it.");
    expect(
      renderToStaticMarkup(<RequestPeekCard wait={{ kind: "plan" }} />),
    ).toContain("Approve it, or ask for changes, with your next message.");
  });

  it("shows the approval card with approve, always and decline for an open request", () => {
    const html = renderToStaticMarkup(
      <RequestBookProvider
        book={{
          peeks: new Map([
            [
              "approval_one",
              {
                request: {
                  forSession: true,
                  id: "approval_one",
                  kind: "approval",
                  summary: "pnpm test",
                },
                status: "open",
              },
            ],
          ]),
          respond: ignore,
          watch: () => ignore,
        }}
      >
        <RequestPeekCard
          wait={{ kind: "approval", requestId: "approval_one" }}
        />
      </RequestBookProvider>,
    );
    expect(html).toContain("pnpm test");
    expect(html).toContain("Waiting for approval");
    expect(html).toMatch(/>Approve</u);
    expect(html).toContain("Always in this Session");
    expect(html).toMatch(/>Decline</u);
  });
});

describe("lineOfPeek", () => {
  it("says where a request stands while it shows no card", () => {
    expect(lineOfPeek({ status: "sent" })).toBe(
      "Sending your answer to the Node…",
    );
    expect(lineOfPeek({ receipt: "receipt_one", status: "sent" })).toContain(
      "Receipt receipt_one",
    );
    expect(lineOfPeek({ status: "settled" })).toBe("Answered.");
    expect(lineOfPeek({ receipt: "receipt_one", status: "settled" })).toBe(
      "Answered · Receipt receipt_one.",
    );
    expect(lineOfPeek({ status: "unreadable", text: "No." })).toBe("No.");
  });
});

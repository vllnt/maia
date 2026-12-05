import assert from "node:assert/strict";
import test from "node:test";

import { formatGithubResult } from "./format.js";

const at = "2026-11-03T12:00:00.000Z";

void test("an empty Connection list says so", () => {
  assert.equal(
    formatGithubResult({
      command: "connection.github.show",
      result: { connections: [], method: "connection.github.show" },
    }),
    "No GitHub Connections.\n",
  );
});

void test("an empty status says no pull request is linked", () => {
  assert.equal(
    formatGithubResult({
      command: "pr.status",
      result: { method: "pr.status", sessionId: "session_1", statuses: [] },
    }),
    "No pull requests linked.\n",
  );
});

void test("a link that was never polled shows dashes, and a failed poll names why", () => {
  const text = formatGithubResult({
    command: "pr.status",
    result: {
      method: "pr.status",
      sessionId: "session_1",
      statuses: [
        {
          link: {
            allowedAuthors: [],
            connectionId: "githubconn_1",
            createdAt: at,
            linkId: "prlink_1",
            number: 3,
            repository: "example-org/example-repo",
            revision: "1",
            sessionId: "session_1",
            updatedAt: at,
            watching: false,
          },
          pollError: "rate_limited",
          wakes: { delivered: 0, skipped: 0 },
        },
      ],
    },
  });
  assert.match(text, /^LINK +PULL REQUEST +SESSION +WATCH/u);
  assert.match(
    text,
    /prlink_1 +example-org\/example-repo#3 +session_1 +not-watching +1 +authors=- +- +- +- +0 +0 +rate_limited +- +- +- +-\n$/u,
  );
});

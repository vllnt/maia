import { useEffect, useState } from "react";

import { MaiaHost, useHost } from "@maiaos/web-ui";
import { Schema } from "effect";
import { createRoot } from "react-dom/client";

import { createBrowserTransport } from "../../src/platform/browser/index.js";

const Goal = Schema.Struct({ goal: Schema.String });

/**
 * A test screen: it sends `goal.show`, an operation the protocol registry
 * lacks, through `host.request`, and renders the decoded result or the code of
 * the failure.
 */
const GoalProbe = () => {
  const { request } = useHost();
  const [text, setText] = useState("Loading");
  useEffect(() => {
    const controller = new AbortController();
    void request(
      {
        method: "goal.show",
        parameters: { sessionId: "session_one" },
        result: Goal,
      },
      { messageId: "request_goal_probe", signal: controller.signal },
    ).then(
      ({ goal }) => {
        setText(goal);
      },
      (error: unknown) => {
        setText(`Failed: ${String(Reflect.get(new Object(error), "code"))}`);
      },
    );
    return () => {
      controller.abort();
    };
  }, [request]);
  return <p>{text}</p>;
};

const container = document.querySelector("#root");
if (!(container instanceof HTMLElement))
  throw new TypeError("The probe page has no #root element.");

createRoot(container).render(
  <MaiaHost
    identity={{ label: "This Node" }}
    transport={createBrowserTransport({ origin: window.location.origin })}
  >
    <GoalProbe />
  </MaiaHost>,
);

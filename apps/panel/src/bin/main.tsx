import "@maiaos/web-ui/styles.css";

import { AppShell, MaiaHost } from "@maiaos/web-ui";
import { createRoot } from "react-dom/client";

import { createBrowserTransport } from "../platform/browser/index.js";

/** The runtime requests the Node serves later, by issue, for the surfaces that name one. */
const REFERENCES = { agents: ["#386"], routines: ["#386"] };

const container = document.querySelector("#root");
if (!(container instanceof HTMLElement))
  throw new TypeError("The panel page has no #root element.");

createRoot(container).render(
  <MaiaHost
    identity={{ label: "This Node" }}
    references={REFERENCES}
    transport={createBrowserTransport({ origin: window.location.origin })}
  >
    <AppShell />
  </MaiaHost>,
);

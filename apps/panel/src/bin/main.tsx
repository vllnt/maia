import "@maiaos/web-ui/styles.css";
import "../sign-in/sign-in.css";

import { createBrowserTransport } from "@maiaos/sdk/browser";
import {
  clearSession,
  makeSignInStatus,
  readSession,
  signInWithPaste,
  signOut,
  startSession,
} from "@maiaos/sdk/browser/effect";
import { AppShell, MaiaHost } from "@maiaos/web-ui";
import { Effect, Option } from "effect";
import { createRoot } from "react-dom/client";

import { SignInGate } from "../sign-in/index.js";

/** The runtime requests the Node serves later, by issue, for the surfaces that name one. */
const REFERENCES = { agents: ["#386"], routines: ["#386"] };

const container = document.querySelector("#root");
if (!(container instanceof HTMLElement))
  throw new TypeError("The panel page has no #root element.");

/** The origin's session storage, or none where the browser blocks it. */
const sessionStorageOf = (): Storage | undefined => {
  try {
    return window.sessionStorage;
  } catch {
    return;
  }
};

const storage = sessionStorageOf();

const status = makeSignInStatus();

const transport = createBrowserTransport({
  onSignedOut: () => {
    clearSession(storage);
    status.set("signed-out");
  },
  origin: window.location.origin,
  session: () => Option.getOrUndefined(readSession(storage)),
});

/** What a request to the Node's session path touches: this page's origin and its session storage. */
const platform = {
  location: window.location,
  ...(storage === undefined ? {} : { storage }),
};

/** The shell's Sign out control runs this: the shell takes a Promise, so the program runs here, at the entry. */
const signOutOfPage = () => Effect.runPromise(signOut(status, platform));

/** The sign-in form hands the text a person pasted to this, which runs at the entry too. */
const signInWithPasted = (pasted: string) => {
  Effect.runFork(signInWithPaste(status, platform, pasted));
};

createRoot(container).render(
  <SignInGate onSubmit={signInWithPasted} status={status}>
    <MaiaHost
      identity={{ label: "This Node" }}
      references={REFERENCES}
      transport={transport}
    >
      <AppShell signOut={signOutOfPage} />
    </MaiaHost>
  </SignInGate>,
);

Effect.runFork(
  startSession({
    ...platform,
    replaceAddress: (address) => {
      window.history.replaceState(window.history.state, "", address);
    },
  }).pipe(
    Effect.map((state) => {
      status.set(state);
    }),
  ),
);

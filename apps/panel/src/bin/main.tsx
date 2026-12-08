import "@maiaos/web-ui/styles.css";
import "../sign-in/sign-in.css";

import { nextCompactId } from "@maiaos/client-core/id-generator";
import { createBrowserTransport } from "@maiaos/sdk/browser";
import {
  clearSession,
  createBrowserNodeChangeSource,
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

/** What the transport and the change feed reach the Node with: this page's origin and its stored session. */
const browserOptions = {
  onSignedOut: () => {
    clearSession(storage);
    status.set("signed-out");
  },
  origin: window.location.origin,
  session: () => Option.getOrUndefined(readSession(storage)),
};

const transport = createBrowserTransport(browserOptions);

/** The Node's changes over the panel's observation socket, each subscription with its own one-use ticket. */
const changes = createBrowserNodeChangeSource({
  ...browserOptions,
  nextId: nextCompactId,
});

/** What a request to the Node's session path touches: this page's origin and its session storage. */
const platform = {
  location: window.location,
  ...(storage === undefined ? {} : { storage }),
};

/**
 * True when the Node did not confirm it ended the session of this page's
 * last sign-out, for the sign-in notice. A sign-in forgets it.
 */
const watchUnconfirmedSignOut = () => {
  let unconfirmed = false;
  const listeners = new Set<() => void>();
  const set = (next: boolean) => {
    if (next === unconfirmed) return;
    unconfirmed = next;
    listeners.forEach((listener) => {
      listener();
    });
  };
  status.subscribe(() => {
    if (status.current() === "signed-in") set(false);
  });
  return {
    current: () => unconfirmed,
    set,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

const unconfirmedSignOut = watchUnconfirmedSignOut();

/** The shell's Sign out control runs this: the shell takes a Promise, so the program runs here, at the entry. */
const signOutOfPage = () =>
  Effect.runPromise(
    signOut(status, platform).pipe(
      Effect.map((answer) => {
        unconfirmedSignOut.set(answer === "unconfirmed");
      }),
    ),
  );

/** The sign-in form hands the text a person pasted to this, which runs at the entry too. */
const signInWithPasted = (pasted: string) => {
  Effect.runFork(signInWithPaste(status, platform, pasted));
};

createRoot(container).render(
  <SignInGate
    onSubmit={signInWithPasted}
    status={status}
    unconfirmedSignOut={unconfirmedSignOut}
  >
    <MaiaHost
      changes={changes}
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

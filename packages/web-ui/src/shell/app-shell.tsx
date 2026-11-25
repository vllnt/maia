import { useId, useState } from "react";

import { InboxWatch } from "../features/inbox/index.js";
import { useHost } from "../host/index.js";

import { Navigation } from "./navigation.js";
import { SCREENS } from "./registry.js";
import { type SignOut, SignOutControl } from "./sign-out.js";
import { SkewNotice } from "./skew.js";
import { type ScreenId, useScreen } from "./use-screen.js";

const Screen = ({ id }: { readonly id: ScreenId }) => {
  const entry = SCREENS.find((candidate) => candidate.id === id);
  if (entry === undefined) return null;
  const { screen: Current } = entry;
  return <Current />;
};

/**
 * The panel: the Node's name, the navigation and the screen the address
 * names. A Node that refuses this page's protocol version replaces the screen
 * with the reload notice. `InboxWatch` reads the requests that wait on a
 * person for every screen, so a new one notifies while any screen is open. A
 * host that can sign the page out passes `signOut`, and the header shows a Sign
 * out control; without it, the header has none.
 */
export const AppShell = ({ signOut }: { readonly signOut?: SignOut }) => {
  const { identity, skewed } = useHost();
  const { navigate, screen } = useScreen();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  return (
    <div className="maia-panel">
      <header className="shell-header">
        <p className="brand">Maia</p>
        <p className="node-identity">
          <span className="visually-hidden">Node: </span>
          {identity.label}
        </p>
        <button
          aria-controls={menuId}
          aria-expanded={open}
          className="nav-toggle"
          onClick={() => {
            setOpen(!open);
          }}
          type="button"
        >
          Menu
        </button>
        {signOut === undefined ? null : <SignOutControl signOut={signOut} />}
      </header>
      <Navigation
        current={screen}
        id={menuId}
        onChoose={(next) => {
          setOpen(false);
          navigate(next);
        }}
        open={open}
      />
      <main className="shell-main" id="main" tabIndex={-1}>
        {skewed ? (
          <SkewNotice />
        ) : (
          <InboxWatch navigate={navigate}>
            <Screen id={screen} />
          </InboxWatch>
        )}
      </main>
    </div>
  );
};

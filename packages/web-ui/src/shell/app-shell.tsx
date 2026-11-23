import { useId, useState } from "react";

import { useHost } from "../host/index.js";
import {
  AgentsScreen,
  InteractionsScreen,
  RoutinesScreen,
} from "../screens/index.js";

import { Navigation } from "./navigation.js";
import { SkewNotice } from "./skew.js";
import { type ScreenId, useScreen } from "./use-screen.js";

const Screen = ({ id }: { readonly id: ScreenId }) => {
  if (id === "routines") return <RoutinesScreen />;
  if (id === "interactions") return <InteractionsScreen />;
  return <AgentsScreen />;
};

/**
 * The panel: the Node's name, the navigation and the screen the address
 * names. A Node that refuses this page's protocol version replaces the screen
 * with the reload notice.
 */
export const AppShell = () => {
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
        {skewed ? <SkewNotice /> : <Screen id={screen} />}
      </main>
    </div>
  );
};

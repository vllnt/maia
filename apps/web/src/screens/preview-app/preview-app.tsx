"use client";

import { ThemeProvider } from "@vllnt/ui";
import type { ReactElement, ReactNode } from "react";

import { PreviewFrame } from "../../preview-shell/frame-host";
import { NotFoundPanel } from "../../preview-shell/frame-pages";
import { GoalBoardProvider } from "../../preview-shell/goals";
import {
  isShellPath,
  ShellRedirect,
  useHydrated,
  useShellPath,
} from "../../preview-shell/navigation";
import {
  LiveChatTools,
  LiveRequestBook,
  LiveReviewBook,
  LiveSessionCardNode,
  LiveShellProvider,
} from "../../shell-data";
import { ShellSlot, ShellSlotsProvider } from "../../slots";

import { SHELL_SLOT_REGISTRY } from "./slot-registry";

/**
 * The `/preview` app: the frame around every screen (the top bar, the
 * sidebar, the resizable centre, right panel and bottom dock, and the
 * launcher) and the screen the address names. It shows the signed-in
 * Node's data alone: a sign-in prompt while no Node signs the page in, and
 * the screens' skeletons until the Node's first answer. The theme follows
 * the system until the person picks one in Settings › Appearance. The live
 * provider holds the Agents and Routines once, the request book the prompts
 * Sessions wait on, the chat tools file links and forks, the review book
 * the changes and pull requests of the Sessions in view, and the goal board
 * the goals, so the screens and the right panel share one copy.
 */
const Themed = ({ children }: { readonly children: ReactNode }) => (
  <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
    {children}
  </ThemeProvider>
);

const PreviewTree = () => (
  <ShellSlotsProvider registry={SHELL_SLOT_REGISTRY}>
    <LiveShellProvider>
      <LiveRequestBook>
        <LiveChatTools>
          <LiveReviewBook>
            <LiveSessionCardNode>
              <GoalBoardProvider>
                <PreviewFrame>
                  <ShellSlot id="navigation.page" props={{}} />
                </PreviewFrame>
              </GoalBoardProvider>
            </LiveSessionCardNode>
          </LiveReviewBook>
        </LiveChatTools>
      </LiveRequestBook>
    </LiveShellProvider>
  </ShellSlotsProvider>
);

export const PreviewApp = () => (
  <Themed>
    <PreviewTree />
  </Themed>
);

/** What the root page shows, once hydrated, for the address's `path`. */
export const rootScreenOf = (path: string): ReactElement => {
  if (path === "/") return <ShellRedirect carry href="/preview" />;
  return isShellPath(path) ? (
    <PreviewTree />
  ) : (
    <NotFoundPanel homeHref="/preview" />
  );
};

const RootScreen = () => {
  const path = useShellPath();
  return useHydrated() ? rootScreenOf(path) : null;
};

/**
 * The page at `/`, and the static export's `index.html`: a host that finds
 * no file for an address serves this page (the desktop shell does, for any
 * path), so it renders the shell's tree for a `/preview` address and
 * opens `/preview` for `/` itself, keeping the address's query and
 * fragment, so `/#code=<code>` signs the page in at `/preview`, loaded as
 * a new page (`redirectOf`). It decides
 * once hydrated, from the address the browser shows. The server's HTML holds the theme script
 * alone, the same one every other page carries, so a deep link paints in
 * the chosen theme.
 */
export const RootEntry = () => (
  <Themed>
    <RootScreen />
  </Themed>
);

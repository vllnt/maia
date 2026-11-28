import { ThemeProvider } from "@vllnt/ui";
import type { Metadata } from "next";
import type { ReactNode } from "react";

import { PreviewFrame } from "../../src/preview-shell/frame-host";
import { GoalBoardProvider } from "../../src/preview-shell/goals";
import {
  LiveChatTools,
  LiveRequestBook,
  LiveReviewBook,
  LiveShellProvider,
} from "../../src/shell-data";

export const metadata: Metadata = {
  description: "The new Maia shell: the signed-in Node's data.",
  title: { default: "Maia", template: "%s · Maia" },
};

/**
 * The `/preview` frame around every page: the top bar, the sidebar, the
 * resizable centre, right panel and bottom dock, and the launcher. It shows
 * the signed-in Node's data alone: a sign-in prompt while no Node signs the
 * page in, and the pages' skeletons until the Node's first answer. The theme
 * follows the system until the person picks one in Settings › Appearance.
 * The live provider holds the Agents and Routines once, the request book
 * the prompts Sessions wait on, the chat tools file links and forks, the
 * review book the changes and pull requests of the Sessions in view, this
 * layout the goal board, so the pages and the right panel share one copy.
 */
const PreviewLayout = ({ children }: { readonly children: ReactNode }) => (
  <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
    <LiveShellProvider>
      <LiveRequestBook>
        <LiveChatTools>
          <LiveReviewBook>
            <GoalBoardProvider>
              <PreviewFrame>{children}</PreviewFrame>
            </GoalBoardProvider>
          </LiveReviewBook>
        </LiveChatTools>
      </LiveRequestBook>
    </LiveShellProvider>
  </ThemeProvider>
);

export default PreviewLayout;

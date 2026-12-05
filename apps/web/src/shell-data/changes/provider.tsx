"use client";

import { type ReactNode, useMemo } from "react";

import { type PageConnection, rememberOnPage } from "../../connection";
import { PageHost, useConnectedPage } from "../../host";
import { agentChange } from "../../preview-shell/agents";
import {
  TerminalReaderProvider,
  terminalWrite,
} from "../../preview-shell/dock";
import { ProjectAddProvider } from "../../preview-shell/new-project";
import {
  type GithubReader,
  GithubReaderProvider,
} from "../../preview-shell/project-github";
import {
  type PageReader,
  PageReaderProvider,
} from "../../preview-shell/project-page";
import {
  projectChange,
  ProjectReaderProvider,
} from "../../preview-shell/project-settings";
import {
  routineChange,
  routineCreate,
  RoutineReaderProvider,
} from "../../preview-shell/routines";
import {
  type AccountActions,
  AccountActionsProvider,
} from "../../preview-shell/settings";
import { useLiveAgentChange } from "../agents";
import { useLiveProjectAdd, useLiveProjectFind } from "../new-project";
import {
  useLiveGithubAccess,
  useLiveGithubList,
  useLiveGithubNow,
  useLiveGithubWorkspace,
} from "../project-github";
import { useLivePageNow, useLiveProjectPage } from "../project-page";
import { useLiveProjectChange, useLiveProjectRead } from "../project-settings";
import {
  useLiveRoutineChange,
  useLiveRoutineCreate,
  useLiveRoutineRead,
} from "../routines";
import { LiveSessionSearch } from "../search";
import { useLiveTerminalRead, useLiveTerminalWrite } from "../terminal";

/** The GitHub tab's reads of the Node. */
const GITHUB_READER: GithubReader = {
  useAccess: useLiveGithubAccess,
  useList: useLiveGithubList,
  useNow: useLiveGithubNow,
  useWorkspace: useLiveGithubWorkspace,
};

/** The Page tab's reads of the Node. */
const PAGE_READER: PageReader = {
  useNow: useLivePageNow,
  usePage: useLiveProjectPage,
};

/** This browser's sign-out at the Node and its keep-signed-in choice, through the page's connection. */
const accountActionsOf = (page: PageConnection): AccountActions => ({
  remember: (on) => {
    rememberOnPage(window, on);
  },
  signOut: () => {
    page.runtime.runFork(page.connection.signOut);
  },
});

/** The GitHub and Page tabs' reads, Add Project's search and the launcher's search of what Sessions say. */
const ShellReaders = ({
  children,
  live,
}: {
  readonly children: ReactNode;
  readonly live: boolean;
}) => (
  <GithubReaderProvider {...(live ? { reader: GITHUB_READER } : {})}>
    <PageReaderProvider {...(live ? { reader: PAGE_READER } : {})}>
      <ProjectAddProvider
        {...(live ? { find: useLiveProjectFind, hook: useLiveProjectAdd } : {})}
      >
        <LiveSessionSearch live={live}>{children}</LiveSessionSearch>
      </ProjectAddProvider>
    </PageReaderProvider>
  </GithubReaderProvider>
);

/**
 * The changes over one page connection. The live shell's tree sits beside
 * `HostProvider`, so this gives it the connection itself; without one (the
 * server render, the hydration pass) the views get the offline flows, and
 * the tree keeps its shape, so connecting never mounts it again.
 */
export const ChangesOn = ({
  children,
  page,
}: {
  readonly children: ReactNode;
  readonly page?: PageConnection;
}) => {
  const live = page !== undefined;
  const account = useMemo(
    () => (page === undefined ? undefined : accountActionsOf(page)),
    [page],
  );
  return (
    <PageHost {...(live ? { page } : {})}>
      <AccountActionsProvider
        {...(account === undefined ? {} : { actions: account })}
      >
        <agentChange.Provider {...(live ? { hook: useLiveAgentChange } : {})}>
          <routineChange.Provider
            {...(live ? { hook: useLiveRoutineChange } : {})}
          >
            <RoutineReaderProvider
              {...(live ? { reader: useLiveRoutineRead } : {})}
            >
              <routineCreate.Provider
                {...(live ? { hook: useLiveRoutineCreate } : {})}
              >
                <projectChange.Provider
                  {...(live ? { hook: useLiveProjectChange } : {})}
                >
                  <ProjectReaderProvider
                    {...(live ? { reader: useLiveProjectRead } : {})}
                  >
                    <terminalWrite.Provider
                      {...(live ? { hook: useLiveTerminalWrite } : {})}
                    >
                      <TerminalReaderProvider
                        {...(live ? { reader: useLiveTerminalRead } : {})}
                      >
                        <ShellReaders live={live}>{children}</ShellReaders>
                      </TerminalReaderProvider>
                    </terminalWrite.Provider>
                  </ProjectReaderProvider>
                </projectChange.Provider>
              </routineCreate.Provider>
            </RoutineReaderProvider>
          </routineChange.Provider>
        </agentChange.Provider>
      </AccountActionsProvider>
    </PageHost>
  );
};

/**
 * Gives the views the changes they may ask the Node for, each a preview,
 * a confirmation and the Node's receipt (pause and resume a receipt
 * alone), and the Routine page and Project Settings their reads: the views
 * hold a slot, never a request of their own; the Terminal pane its read
 * and its confirmed writes the same way. Sits under the Agent and Routine lists, whose
 * stores show the Node's answers. The frame renders those views once the
 * Node answered, after the page connected.
 */
export const LiveChanges = ({ children }: { readonly children: ReactNode }) => {
  const page = useConnectedPage();
  return (
    <ChangesOn {...(page === undefined ? {} : { page })}>{children}</ChangesOn>
  );
};

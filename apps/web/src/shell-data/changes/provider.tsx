"use client";

import { type ReactNode, useMemo } from "react";

import {
  LOCAL_SHELL_NODE,
  type PageConnection,
  rememberOnPage,
} from "../../connection";
import { type HostPage, PageHost, useConnectedPage } from "../../host";
import { agentChange } from "../../preview-shell/agents";
import { cliChange } from "../../preview-shell/cli-change";
import { CliSignInContext } from "../../preview-shell/cli-sign-in";
import {
  TerminalReaderProvider,
  terminalWrite,
} from "../../preview-shell/dock";
import { GatewayAddContext } from "../../preview-shell/gateway-add";
import { LauncherHandoffProvider } from "../../preview-shell/launcher";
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
  LinksReaderProvider,
  projectChange,
  projectLinkChange,
  ProjectReaderProvider,
} from "../../preview-shell/project-settings";
import { pullRequestMerge } from "../../preview-shell/review";
import {
  routineChange,
  routineCreate,
  RoutineReaderProvider,
} from "../../preview-shell/routines";
import { SecretEntryProvider } from "../../preview-shell/secrets";
import {
  sessionShip,
  SessionTabReaderProvider,
} from "../../preview-shell/session-tab";
import { RunningJobsReaderProvider } from "../../preview-shell/sessions-panel";
import {
  type AccountActions,
  AccountActionsProvider,
} from "../../preview-shell/settings";
import { useLiveAgentChange } from "../agents";
import { useLiveCliChange } from "../cli-change";
import { useLiveCliSignIn } from "../cli-sign-in";
import { liveGatewayAddOf } from "../gateway-add";
import {
  useLiveGithubSearch,
  useLiveProjectAdd,
  useLiveProjectFind,
} from "../new-project";
import {
  useLiveGithubAccess,
  useLiveGithubList,
  useLiveGithubNow,
  useLiveGithubWorkspace,
} from "../project-github";
import { LIVE_LINKS_READER, useLiveProjectLinkChange } from "../project-links";
import {
  useLivePageHistory,
  useLivePageNow,
  useLivePageWriter,
  useLiveProjectPage,
  useLiveProjectPages,
} from "../project-page";
import { useLiveProjectChange, useLiveProjectRead } from "../project-settings";
import {
  createPendingMergeStore,
  PENDING_MERGE_CONTEXT,
  useLivePullRequestMerge,
} from "../review";
import {
  useLiveRoutineChange,
  useLiveRoutineCreate,
  useLiveRoutineRead,
} from "../routines";
import { LiveSessionSearch } from "../search";
import { useLiveSecretEntry } from "../secret";
import {
  useLiveRunningJobs,
  useLiveSessionShip,
  useLiveSessionTab,
} from "../session-tab";
import { useLiveTerminalRead, useLiveTerminalWrite } from "../terminal";

/** The GitHub tab's reads of the Node. */
const GITHUB_READER: GithubReader = {
  useAccess: useLiveGithubAccess,
  useList: useLiveGithubList,
  useNow: useLiveGithubNow,
  useWorkspace: useLiveGithubWorkspace,
};

/** The Home tab's page reads and writes through the Node. */
const PAGE_READER: PageReader = {
  useHistory: useLivePageHistory,
  useNow: useLivePageNow,
  usePage: useLiveProjectPage,
  usePages: useLiveProjectPages,
  useWriter: useLivePageWriter,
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

/**
 * The GitHub, Home and Session tabs' reads, the Session rows' background
 * jobs, Add Project's search, the launcher's search of what Sessions say,
 * setting a secret where the page may take its value, and the Project's
 * links on every machine.
 */
const ShellReaders = ({
  children,
  live,
  secretEntry,
}: {
  readonly children: ReactNode;
  readonly live: boolean;
  readonly secretEntry: boolean;
}) => {
  const pendingMerges = useMemo(() => createPendingMergeStore(), []);
  const PendingMergeProvider = PENDING_MERGE_CONTEXT;
  return (
    <GithubReaderProvider {...(live ? { reader: GITHUB_READER } : {})}>
      <PageReaderProvider {...(live ? { reader: PAGE_READER } : {})}>
        <ProjectAddProvider
          {...(live
            ? {
                find: useLiveProjectFind,
                github: useLiveGithubSearch,
                hook: useLiveProjectAdd,
              }
            : {})}
        >
          <SecretEntryProvider
            {...(secretEntry ? { hook: useLiveSecretEntry } : {})}
          >
            <SessionTabReaderProvider
              {...(live ? { reader: useLiveSessionTab } : {})}
            >
              <sessionShip.Provider
                {...(live ? { hook: useLiveSessionShip } : {})}
              >
                <PendingMergeProvider value={pendingMerges}>
                  <pullRequestMerge.Provider
                    {...(live ? { hook: useLivePullRequestMerge } : {})}
                  >
                    <RunningJobsReaderProvider
                      {...(live ? { reader: useLiveRunningJobs } : {})}
                    >
                      <projectLinkChange.Provider
                        {...(live ? { hook: useLiveProjectLinkChange } : {})}
                      >
                        <LinksReaderProvider
                          {...(live ? { reader: LIVE_LINKS_READER } : {})}
                        >
                          <LiveSessionSearch live={live}>
                            {children}
                          </LiveSessionSearch>
                        </LinksReaderProvider>
                      </projectLinkChange.Provider>
                    </RunningJobsReaderProvider>
                  </pullRequestMerge.Provider>
                </PendingMergeProvider>
              </sessionShip.Provider>
            </SessionTabReaderProvider>
          </SecretEntryProvider>
        </ProjectAddProvider>
      </PageReaderProvider>
    </GithubReaderProvider>
  );
};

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
  readonly page?: HostPage;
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
                        <cliChange.Provider
                          {...(live ? { hook: useLiveCliChange } : {})}
                        >
                          <CliSignInContext
                            value={live ? useLiveCliSignIn : undefined}
                          >
                            <GatewayAddContext value={liveGatewayAddOf(page)}>
                              <ShellReaders
                                live={live}
                                secretEntry={page?.secretEntry === true}
                              >
                                {children}
                              </ShellReaders>
                            </GatewayAddContext>
                          </CliSignInContext>
                        </cliChange.Provider>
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

/** The Node a connected page reaches: this machine's, or another. */
const reachedOf = (page: HostPage) =>
  page.nodes?.current.key === LOCAL_SHELL_NODE.key ? "local" : "other";

/**
 * Gives the views the changes they may ask the Node for, each a preview,
 * a confirmation and the Node's receipt (pause and resume a receipt
 * alone), and the Routine page and Project Settings their reads: the views
 * hold a slot, never a request of their own; the Terminal pane its read
 * and its confirmed writes the same way. Sits under the Agent and Routine lists, whose
 * stores show the Node's answers. The frame renders those views once the
 * Node answered, after the page connected. The launcher a person opened
 * before the first connection stays open in the tree it mounts.
 */
export const LiveChanges = ({ children }: { readonly children: ReactNode }) => {
  const page = useConnectedPage();
  return (
    <LauncherHandoffProvider
      {...(page === undefined ? {} : { reached: reachedOf(page) })}
    >
      <ChangesOn {...(page === undefined ? {} : { page })}>
        {children}
      </ChangesOn>
    </LauncherHandoffProvider>
  );
};

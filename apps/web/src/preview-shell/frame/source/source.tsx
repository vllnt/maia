"use client";

import { createContext, type ReactNode, use } from "react";

import type {
  BadgeSetter,
  BuildFacts,
  MenuBinder,
  ReleaseChannel,
  ShellBoot,
  ShellFailure,
  ShellSource,
  ShellStatus,
} from "./shell";

const SourceContext = createContext<ShellSource | undefined>(undefined);

const StatusContext = createContext<ShellStatus>("starting");

const FailureContext = createContext<ShellFailure | undefined>(undefined);

const BootContext = createContext<ShellBoot | undefined>(undefined);

const ChannelContext = createContext<ReleaseChannel>("stable");

const CheckoutContext = createContext<string | undefined>(undefined);

const BuildContext = createContext<BuildFacts>({});

const UnconfirmedSignOutContext = createContext(false);

const MenuBinderContext = createContext<MenuBinder | undefined>(undefined);

const BadgeContext = createContext<BadgeSetter | undefined>(undefined);

const NO_BUILD: BuildFacts = {};

/** Gives the shell its data source and where it stands; no source shows nothing. */
export const ShellSourceProvider = ({
  about = NO_BUILD,
  bindMenu,
  boot,
  channel = "stable",
  checkout,
  children,
  failure,
  setBadge,
  source,
  status = source === undefined ? "starting" : "ready",
  unconfirmedSignOut = false,
}: {
  /** What About names of the app and the Node; nothing until they answer. */
  readonly about?: BuildFacts;
  /** A shell's native menu bar; none in a browser. */
  readonly bindMenu?: MenuBinder;
  /** The boot screen, while a shell hosting the page has no Node. */
  readonly boot?: ShellBoot;
  /** The release channel the bar badges; Stable until the host knows. */
  readonly channel?: ReleaseChannel;
  /** The checkout a dev Node runs from, as `branch@0123456`. */
  readonly checkout?: string | undefined;
  readonly children: ReactNode;
  /** Why the first read failed, while `status` is `failed`. */
  readonly failure?: ShellFailure;
  /** A shell's app icon badge; none in a browser. */
  readonly setBadge?: BadgeSetter;
  readonly source?: ShellSource;
  readonly status?: ShellStatus;
  /**
   * True when the Node did not confirm it ended the session of this tab's
   * last sign-out. It outlives the source, which a sign-out removes.
   */
  readonly unconfirmedSignOut?: boolean;
}) => (
  <StatusContext value={status}>
    <BootContext value={boot}>
      <ChannelContext value={channel}>
        <CheckoutContext value={checkout}>
          <BuildContext value={about}>
            <FailureContext value={failure}>
              <UnconfirmedSignOutContext value={unconfirmedSignOut}>
                <MenuBinderContext value={bindMenu}>
                  <BadgeContext value={setBadge}>
                    <SourceContext value={source}>{children}</SourceContext>
                  </BadgeContext>
                </MenuBinderContext>
              </UnconfirmedSignOutContext>
            </FailureContext>
          </BuildContext>
        </CheckoutContext>
      </ChannelContext>
    </BootContext>
  </StatusContext>
);

/** The boot screen while a shell hosting the page has no Node; none otherwise. */
export const useShellBoot = () => use(BootContext);

/** The release channel of the running app; Stable until the host knows. */
export const useShellChannel = () => use(ChannelContext);

/** A shell's native menu bar; none in a browser. */
export const useShellMenuBinder = () => use(MenuBinderContext);

/** A shell's app icon badge; none in a browser. */
export const useShellBadge = () => use(BadgeContext);

/** The checkout a dev Node runs from; none on any other build. */
export const useShellCheckout = () => use(CheckoutContext);

/** What About names of the app and the Node; nothing until they answer. */
export const useShellBuild = () => use(BuildContext);

/** True when the Node did not confirm it ended the session of this tab's last sign-out. */
export const useShellUnconfirmedSignOut = () => use(UnconfirmedSignOutContext);

/** Why the Node's first read failed, and its Retry; none otherwise. */
export const useShellFailure = () => use(FailureContext);

/** The page's data source; none before the Node's first answer. */
export const useShellSource = () => use(SourceContext);

/** Where the shell stands with the Node. */
export const useShellStatus = () => use(StatusContext);

const EPOCH = new Date(0).toISOString();

/** The clock of the Node's last read (ISO); the epoch before the first. */
export const useShellNow = () => useShellSource()?.now ?? EPOCH;

/** What the last command left to say, under the rail; nothing when all went well. */
export const CommandNotice = () => {
  const notice = useShellSource()?.notice;
  if (notice === undefined) return null;
  return (
    <p
      className="px-[var(--shell-rail-row-pad-l)] pb-2 text-[length:var(--shell-fs-meta)] text-[oklch(var(--status-failed))]"
      role="status"
    >
      {notice}
    </p>
  );
};

import { useEffect } from "react";

import type { Effect } from "effect";

import {
  type HostPage,
  type PageBuild,
  useChannel,
  useHost,
} from "../../../host";
import type { BadgeSetter, MenuBinder } from "../../../preview-shell";

/** The build the page runs, and the native menu bar and app badge of a shell hosting it. */
export type ShellBuild = PageBuild & {
  readonly bindMenu?: MenuBinder;
  readonly setBadge?: BadgeSetter;
};

/** The build before the host answers: Stable, with nothing for About. */
export const NO_BUILD: PageBuild = { about: {}, channel: "stable" };

/**
 * The build the bar badges and About names, with the menu bar and badge of
 * the shell hosting the page; `run` runs each of the shell's programs in the
 * page's runtime. The browser has neither.
 */
export const buildOf = (
  { about, channel, checkout }: PageBuild,
  shell:
    Pick<NonNullable<HostPage["shell"]>, "bindMenu" | "setBadge"> | undefined,
  run: (program: Effect.Effect<void>) => void,
): ShellBuild => ({
  about,
  channel,
  ...(checkout === undefined ? {} : { checkout }),
  ...(shell === undefined
    ? {}
    : {
        bindMenu: (menus, onPick) => {
          run(shell.bindMenu(menus, onPick));
        },
        setBadge: (count) => {
          run(shell.setBadge(count));
        },
      }),
});

/** Hands the shell the release channel the bar badges, a dev Node's checkout, what About names and a shell's menu bar. */
export const LiveChannel = ({
  onChannel,
}: {
  readonly onChannel: (build: ShellBuild) => void;
}) => {
  const { about, channel, checkout } = useChannel();
  const { runtime, shell } = useHost();
  useEffect(() => {
    onChannel(
      buildOf(
        { about, channel, ...(checkout === undefined ? {} : { checkout }) },
        shell,
        (program) => {
          runtime.runFork(program);
        },
      ),
    );
  }, [about, channel, checkout, onChannel, runtime, shell]);
  return null;
};

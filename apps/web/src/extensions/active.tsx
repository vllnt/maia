"use client";

import { createContext, type ReactNode, use } from "react";

import {
  activeExtensions,
  DISABLED_EXTENSIONS,
  SHELL_EXTENSIONS,
  type ShellExtension,
} from "./registry";

const ActiveContext = createContext<readonly ShellExtension[]>(
  activeExtensions(SHELL_EXTENSIONS, DISABLED_EXTENSIONS),
);

/** Gives the shell below it these active extensions, in place of the registry's. */
export const ActiveExtensionsProvider = ({
  active,
  children,
}: {
  readonly active: readonly ShellExtension[];
  readonly children: ReactNode;
}) => <ActiveContext value={active}>{children}</ActiveContext>;

/** Its children while the extension `id` is active, else the fallback. */
export const ActiveExtension = ({
  children,
  fallback = null,
  id,
}: {
  readonly children: ReactNode;
  readonly fallback?: ReactNode;
  readonly id: string;
}): ReactNode =>
  use(ActiveContext).some((extension) => extension.id === id)
    ? children
    : fallback;

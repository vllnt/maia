"use client";

import { createContext, type ReactNode, use } from "react";

import type { SettingsData } from "../catalog";

const SettingsContext = createContext<SettingsData | undefined>(undefined);

/**
 * Gives Settings the Node's settings, from the adapter of the Node that
 * signed the page in. Settings never learns how the adapter reads them: a
 * poll today, the Node's push later.
 */
export const SettingsSourceProvider = ({
  children,
  data,
}: {
  readonly children: ReactNode;
  readonly data?: SettingsData;
}) => <SettingsContext value={data}>{children}</SettingsContext>;

/** The Node's settings as last read; none before the first read. */
export const useSettingsData = () => use(SettingsContext);

"use client";

import { useCustomize } from "../../customize";

import type { Density } from "./appearance";

/**
 * The row density of the Settings pages: the one a person's interface
 * document holds, so these rows and the shell's agree and Customise is the
 * one place that sets it. A preview counts, so the rows show a density
 * before a person keeps it.
 */
export const useDensity = (): Density => useCustomize().config.theme.density;

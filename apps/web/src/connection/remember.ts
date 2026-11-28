import {
  PANEL_SESSION_STORAGE_KEY,
  type SessionStorage,
} from "@maiaos/sdk/browser/effect";
import { Option } from "effect";

/** The origin's choice to keep the sign-in on this device: `"true"` keeps it, anything else does not. */
export const REMEMBER_KEY = "maia.panel.remember";

/**
 * Whether this device keeps the sign-in: off unless the person turned it on.
 * The reviewed panel contract (#389) keeps the session value in the tab's
 * session storage; keeping it longer is the person's explicit choice.
 */
export const remembers = (local?: SessionStorage): boolean =>
  local?.getItem(REMEMBER_KEY) === "true";

/** A storage that lives as long as the page: the tab's place for the sign-in where the browser blocks session storage. */
const memoryStorage = (): SessionStorage => {
  const values = new Map<string, string>();
  return {
    getItem: (key) => Option.getOrNull(Option.fromNullishOr(values.get(key))),
    removeItem: (key) => {
      values.delete(key);
    },
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
};

/**
 * Where the page keeps its half of the sign-in. By default it lives in the
 * tab's session storage, as the reviewed contract says. Remembered (the
 * person turned it on), it lives in the origin's local storage, so every tab
 * and a restarted browser stay signed in until the Node's credential expires. The other half is the Node's HttpOnly cookie, which no
 * script can read, so this half alone grants nothing. Removing clears both
 * places, so a sign-out never leaves a copy behind. Where the browser
 * blocks session storage, the tab keeps the value in memory instead: it
 * never reaches local storage unless the person turned remembering on.
 */
export const rememberingStorage = (
  blockable?: SessionStorage,
  local?: SessionStorage,
): SessionStorage => {
  const session = blockable ?? memoryStorage();
  if (local === undefined) return session;
  const chosen = () => (remembers(local) ? local : session);
  const other = () => (remembers(local) ? session : local);
  return {
    // A value left in the other place (kept there by an earlier default)
    // moves to the chosen one, so the tab stays signed in and no copy stays.
    getItem: (key) => {
      const held = chosen().getItem(key);
      if (held !== null) return held;
      const left = other().getItem(key);
      if (left === null) return left;
      other().removeItem(key);
      chosen().setItem(key, left);
      return left;
    },
    removeItem: (key) => {
      local.removeItem(key);
      session.removeItem(key);
    },
    setItem: (key, value) => {
      other().removeItem(key);
      chosen().setItem(key, value);
    },
  };
};

/** The page's two storages, as `setRemembered` moves the sign-in between them. */
export type PageStorages = {
  readonly local: SessionStorage;
  readonly session?: SessionStorage;
};

/**
 * Turns keeping the sign-in on this device on or off, moving the held value
 * to the matching place so the current tab stays signed in.
 */
export const setRemembered = (
  on: boolean,
  { local, session }: PageStorages,
): void => {
  const from = on ? session : local;
  const to = on ? local : session;
  const value = from?.getItem(PANEL_SESSION_STORAGE_KEY) ?? undefined;
  local.setItem(REMEMBER_KEY, on ? "true" : "false");
  if (value === undefined || to === undefined) return;
  to.setItem(PANEL_SESSION_STORAGE_KEY, value);
  from?.removeItem(PANEL_SESSION_STORAGE_KEY);
};

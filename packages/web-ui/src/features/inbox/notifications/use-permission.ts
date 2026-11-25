import { useCallback, useEffect, useState } from "react";

import { Effect } from "effect";

import {
  askPermission,
  type BrowserPermission,
  launchBrowser,
  permissionNow,
} from "./browser.js";

/** The browser's permission to notify, and the way to ask for it from a click. */
export type Permission = {
  /** Asks the person, once per click. */
  readonly turnOn: () => void;
  /** `unsupported` until the browser answers, so a page that renders before it shows nothing. */
  readonly value: BrowserPermission;
};

/** The browser's permission to notify while the component stays mounted. */
export const usePermission = (): Permission => {
  const [value, setValue] = useState<BrowserPermission>("unsupported");
  useEffect(
    () =>
      launchBrowser(
        permissionNow.pipe(
          Effect.map((permission) => {
            setValue(permission);
          }),
        ),
      ),
    [],
  );
  const turnOn = useCallback(() => {
    launchBrowser(
      askPermission.pipe(
        Effect.map((permission) => {
          setValue(permission);
        }),
      ),
    );
  }, []);
  return { turnOn, value };
};

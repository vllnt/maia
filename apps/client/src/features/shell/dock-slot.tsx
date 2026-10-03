import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
} from "react";

/** Sets what the shell's dock shows; absent outside a shell. */
export const DockHost = createContext<
  ((content: ReactNode) => void) | undefined
>(undefined);

/**
 * Puts a page's own command dock, such as the Session composer, in the
 * shell's dock under the quick navigation. The shell renders the content,
 * so it must take everything it needs as props. Outside a shell it renders
 * in place.
 */
export function ShellDock({ children }: { readonly children: ReactNode }) {
  const show = useContext(DockHost);
  useLayoutEffect(() => {
    show?.(children);
  }, [children, show]);
  useLayoutEffect(
    () => () => {
      show?.(null);
    },
    [show],
  );
  return show === undefined ? children : null;
}

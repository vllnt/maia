"use client";

import { type ComponentProps, useEffect, useEffectEvent, useRef } from "react";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

/**
 * The shell's one door to the router for links and search params: new
 * shell code imports these instead of `next/*`, so the router can change
 * in this file alone.
 */

/** An in-app link: client navigation, prefetch, middle-click. */
export const ShellLink = (props: ComponentProps<typeof Link>) => (
  <Link {...props} />
);

/** One search parameter of the address; `undefined` when absent. */
export const useSearchParameter = (name: string): string | undefined =>
  useSearchParams().get(name) ?? undefined;

/** The address in view: its path and its query, so a change of either shows. */
export const useAddress = (): string => {
  const query = useSearchParams().toString();
  const path = usePathname();
  return query === "" ? path : `${path}?${query}`;
};

/**
 * Calls `onChange` once the address changes after the first render. It
 * reads the query, so it belongs under a `Suspense` boundary.
 */
export const useAddressChange = (onChange: () => void) => {
  const address = useAddress();
  const changed = useEffectEvent(onChange);
  const seen = useRef(address);
  useEffect(() => {
    if (seen.current === address) return;
    seen.current = address;
    changed();
  }, [address]);
};

/** Goes to an in-app address, as a link click would. */
export const useNavigate = () => {
  const router = useRouter();
  return (href: string) => {
    router.push(href);
  };
};

/** Moves to an in-app address in place of this one, so Back skips the old one. */
export const useReplace = () => {
  const router = useRouter();
  return (href: string) => {
    router.replace(href);
  };
};

/** Renders nothing and moves to `href` in place of this address once mounted. */
export const ShellRedirect = ({ href }: { readonly href: string }) => {
  const replace = useReplace();
  const moved = useEffectEvent(() => {
    replace(href);
  });
  useEffect(() => {
    moved();
  }, [href]);
  return null;
};

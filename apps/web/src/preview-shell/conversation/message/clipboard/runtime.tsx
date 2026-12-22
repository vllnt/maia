"use client";

import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

import { Layer, ManagedRuntime } from "effect";

import {
  browserPageAnchor,
  followAnchoredMessage,
  followAnchors,
  type PageAnchor,
} from "./anchor";
import { browserClipboard, type Clipboard } from "./clipboard";

/** What the message actions run on: the clipboard and the page's address. */
export type MessageServices = Clipboard | PageAnchor;

export type MessageRuntime = ManagedRuntime.ManagedRuntime<
  MessageServices,
  never
>;

/** The browser's clipboard and address. */
export const browserMessageLayer: Layer.Layer<MessageServices> = Layer.mergeAll(
  browserClipboard,
  browserPageAnchor,
);

const RuntimeContext = createContext<MessageRuntime | undefined>(undefined);

/**
 * The message actions' runtime for one transcript. The runtime builds its
 * layers on first use and they hold no resources, so making it during render
 * costs nothing on the server. While the transcript shows, it opens the page on the
 * message the hash names, now and on every change.
 */
export const MessageRuntimeProvider = ({
  children,
  layer = browserMessageLayer,
}: {
  readonly children: ReactNode;
  readonly layer?: Layer.Layer<MessageServices>;
}) => {
  const runtime = useMemo(() => ManagedRuntime.make(layer), [layer]);
  useEffect(() => runtime.runCallback(followAnchors), [runtime]);
  return (
    <RuntimeContext.Provider value={runtime}>
      {children}
    </RuntimeContext.Provider>
  );
};

/** The runtime the message actions run in; absent outside a transcript. */
export const useMessageRuntime = () => useContext(RuntimeContext);

/** The id of the message the page's hash names, inside a transcript; absent when it names none. */
export const useAnchoredMessage = (): string | undefined => {
  const runtime = useMessageRuntime();
  const [anchored, setAnchored] = useState<string>();
  useEffect(
    () => runtime?.runCallback(followAnchoredMessage(setAnchored)),
    [runtime],
  );
  return anchored;
};

import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useState,
} from "react";

import type { RecordsSurface } from "@maiaos/client-core/records";
import type { MaiaTransport } from "@maiaos/sdk";

import { type HostReads, makeHostReads } from "./client.js";

/** Which Node the host's transport reaches, in the words a person reads. */
export type NodeIdentity = {
  readonly label: string;
};

/** The issue references a host tracks each surface's runtime request under. */
export type RuntimeReferences = Partial<
  Record<RecordsSurface, readonly string[]>
>;

/** What the host gives the screens. */
export type MaiaHostProps = {
  readonly children: ReactNode;
  readonly identity: NodeIdentity;
  /** Named beside a surface the Node does not serve yet. */
  readonly references?: RuntimeReferences;
  /** The one way to the Node. Keep it stable: a new transport restarts every screen. */
  readonly transport: MaiaTransport;
};

/** What a screen reads from its host. */
export type HostValue = {
  readonly identity: NodeIdentity;
  readonly reads: HostReads;
  readonly references: RuntimeReferences;
  /** The Node refuses this client's protocol version; the page needs a reload. */
  readonly skewed: boolean;
};

const NO_REFERENCES: RuntimeReferences = {};

const HostContext = createContext<HostValue | undefined>(undefined);

/**
 * Gives the screens a ready host value. `MaiaHost` builds the value from a
 * transport; a test or a story supplies one directly.
 */
export const HostProvider = ({
  children,
  value,
}: {
  readonly children: ReactNode;
  readonly value: HostValue;
}) => <HostContext value={value}>{children}</HostContext>;

/**
 * The one provider every screen needs. The host supplies the SDK transport
 * and the Node identity; the screens never choose a transport, hold a
 * credential or write business state to storage.
 */
export const MaiaHost = ({
  children,
  identity,
  references = NO_REFERENCES,
  transport,
}: MaiaHostProps) => {
  const [skewed, setSkewed] = useState(false);
  const reads = useMemo(
    () =>
      makeHostReads(transport, () => {
        setSkewed(true);
      }),
    [transport],
  );
  const value = useMemo(
    () => ({ identity, reads, references, skewed }),
    [identity, reads, references, skewed],
  );
  return <HostProvider value={value}>{children}</HostProvider>;
};

/** The host a screen renders in; a screen outside `MaiaHost` is a bug. */
export const useHost = (): HostValue => {
  const value = useContext(HostContext);
  if (value === undefined) {
    throw new Error("Render the Maia screens inside <MaiaHost>.");
  }
  return value;
};

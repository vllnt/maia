import { type Front, startFront } from "../scripts/front.ts";
import { webPorts } from "../scripts/ports.ts";

import {
  type NodeOptions,
  pairingLink,
  startNode,
  type TestNode,
} from "./node.ts";
import { type Seeded, seedNode } from "./seed.ts";

/** What a spec runs against: the test Node, the HTTPS front, and the records seeded in the Node. */
export type Stack = {
  readonly front: Front;
  readonly node: TestNode;
  readonly seeded: Seeded;
};

/** The HTTPS front's origin is a setting of the Node, so the Node starts first and the front after it. */
export const startStack = async (options?: NodeOptions): Promise<Stack> => {
  const { front: frontPort, next: nextPort } = webPorts().e2e;
  const node = await startNode(
    `https://127.0.0.1:${String(frontPort)}`,
    options,
  );
  try {
    const seeded = await seedNode(node.client, node.root);
    const nodePort = Number(new URL(node.origin).port);
    const front = await startFront({ nextPort, nodePort, port: frontPort });
    return { front, node, seeded };
  } catch (error: unknown) {
    await node.stop();
    throw error;
  }
};

export const stopStack = async (stack: Stack | undefined) => {
  await stack?.front.close();
  await stack?.node.stop();
};

/** A fresh sign-in link for the front, as `maia panel open` prints it. */
export const freshLink = ({ front, node }: Stack) =>
  pairingLink(node, front.origin);

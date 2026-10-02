import type { AppRoute } from "@maiaos/client-core/navigation";

import { WorkspaceScopeBoundary } from "../../workspace";
import { CockpitPage } from "../frame";
import { usePageKeys } from "../provider";

const VOICE: AppRoute = { name: "voice" };
const NO_IDS: readonly string[] = [];

/** `/voice`: the voice conversation, reachable from Settings and search. */
export function VoicePage() {
  usePageKeys({ ids: NO_IDS, route: VOICE });
  return (
    <CockpitPage dock={null} nav={false} route={VOICE} title="Voice">
      <WorkspaceScopeBoundary />
    </CockpitPage>
  );
}

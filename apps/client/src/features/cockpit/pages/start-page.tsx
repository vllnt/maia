import type { AppRoute } from "@maiaos/client-core/navigation";

import { DetailTemplate } from "../../shell";
import { CockpitPage } from "../frame";
import { gateFor } from "../lists";
import { OnboardingPanel } from "../onboarding";
import { useCockpitContext, usePageKeys } from "../provider";

const START: AppRoute = { name: "start" };
const NO_IDS: readonly string[] = [];

/** Get started: Node, accounts, existing sessions and the first Session. */
export function StartBody({ route = START }: { readonly route?: AppRoute }) {
  const { dispatch, nodes, onboarding, state } = useCockpitContext();
  usePageKeys({ ids: NO_IDS, route });
  if (state === undefined || onboarding === undefined) return null;
  const [node] = nodes;
  return (
    <DetailTemplate>
      <OnboardingPanel
        cockpit={state}
        controls={onboarding}
        {...(node === undefined ? {} : { node })}
        onNewSession={() => {
          dispatch({ overlay: { kind: "new" }, type: "overlay" });
        }}
      />
    </DetailTemplate>
  );
}

/** `/start`: Get started, reachable at any time. */
export function StartPage() {
  const context = useCockpitContext();
  return (
    <CockpitPage route={START} title="Get started">
      {gateFor(context) ?? <StartBody />}
    </CockpitPage>
  );
}

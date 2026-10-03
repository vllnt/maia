import type { AppRoute } from "@maiaos/client-core/navigation";
import { Text, View } from "@tamagui/core";

import { IconButton, semanticLabelProps } from "../../../ui/atoms";
import { formatCount } from "../../../ui/molecules";

import { DESTINATIONS } from "./model";

function CountBadge({ count }: { readonly count: number }) {
  return (
    <View
      alignItems="center"
      aria-hidden
      backgroundColor="$statusWarningForeground"
      borderRadius="$pill"
      justifyContent="center"
      minWidth={18}
      paddingHorizontal="$space1"
      pointerEvents="none"
      position="absolute"
      right={-6}
      top={-6}
    >
      <Text color="$primaryForeground" fontSize="$meta" fontWeight="600">
        {count > 99 ? "99+" : formatCount(count)}
      </Text>
    </View>
  );
}

/**
 * The quick navigation chips above the command dock: Home, what needs
 * attention (with its count), every Session and the Nodes. Each names its
 * page in a tooltip, and the current page's chip is the current page.
 */
export function QuickNav({
  attention,
  current,
  onGo,
}: {
  readonly attention: number;
  readonly current: AppRoute["name"];
  readonly onGo: (route: AppRoute) => void;
}) {
  return (
    <View
      flexDirection="row"
      gap="$space2"
      role="navigation"
      {...semanticLabelProps("Pages")}
    >
      {DESTINATIONS.map((destination) => {
        const badge = destination.route.name === "attention" && attention > 0;
        return (
          <View key={destination.route.name} position="relative">
            <IconButton
              current={current === destination.route.name}
              glyph={destination.glyph}
              label={
                badge
                  ? `${destination.label}, ${formatCount(attention)}`
                  : destination.label
              }
              onPress={() => {
                onGo(destination.route);
              }}
              tooltip="above"
              variant="surface"
            />
            {badge ? <CountBadge count={attention} /> : undefined}
          </View>
        );
      })}
    </View>
  );
}

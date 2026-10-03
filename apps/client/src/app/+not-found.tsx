import { useNavigation } from "../features/shell";
import { InlineState } from "../ui/molecules";

export default function NotFoundRoute() {
  const navigation = useNavigation();
  return (
    <InlineState
      action={{
        label: "Go home",
        onPress: () => {
          navigation.go({ name: "home" });
        },
      }}
      text="This page doesn’t exist."
    />
  );
}

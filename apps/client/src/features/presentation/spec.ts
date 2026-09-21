import type { Spec } from "@json-render/react-native";
import {
  type PresentationDirectoryResult,
  presentationDirectoryResultSchema,
} from "@maiaos/client-core/presentation";

/** Effect-backed protocol admission precedes every renderer/data lookup. */
export const admitDirectory = (
  input: unknown,
): { readonly page: PresentationDirectoryResult; readonly spec: Spec } => {
  const page = presentationDirectoryResultSchema.parse(input);
  return {
    page,
    spec: {
      elements: Object.fromEntries(
        Object.entries(page.spec.elements).map(([key, element]) => [
          key,
          {
            children: [...element.children],
            props: { ...element.props },
            type: element.type,
          },
        ]),
      ),
      root: page.spec.root,
    },
  };
};

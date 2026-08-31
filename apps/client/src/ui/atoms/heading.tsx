import { Text } from "@tamagui/core";
import type { ComponentProps } from "react";

export type HeadingProps = ComponentProps<typeof Text> & {
  level: 1 | 2 | 3 | 4 | 5 | 6;
};

const maiaHeading = Text.styleable<HeadingProps>(
  ({ level, ...props }, ref) => (
    <Text
      {...props}
      accessibilityRole="header"
      aria-level={level}
      ref={ref}
      role="heading"
    />
  ),
  {
    staticConfig: {
      componentName: "MaiaHeading",
      isText: true,
    },
  },
);

export { maiaHeading as Heading };

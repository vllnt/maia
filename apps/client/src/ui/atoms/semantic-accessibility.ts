const ariaLabelProperty = "aria-label" as const;

export function semanticLabelProps(label: string) {
  return {
    accessibilityLabel: label,
    [ariaLabelProperty]: label,
  };
}

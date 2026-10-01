export const maximumTerminalIdentifierCharacters = 128;
export const maximumTerminalRevisionCharacters = 19;
export const maximumTerminalGeneration = 65_535;

const terminalIdentifierPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u;
const terminalRevisionPattern = /^(?:0|[1-9]\d*)$/u;
const maximumTerminalRevision = "9223372036854775807";

export function isTerminalGenerationAllowed(generation: number) {
  return (
    Number.isSafeInteger(generation) &&
    generation >= 1 &&
    generation <= maximumTerminalGeneration
  );
}

export function isTerminalIdentifierAllowed(value: string) {
  return (
    value.length > 0 &&
    value.length <= maximumTerminalIdentifierCharacters &&
    terminalIdentifierPattern.test(value)
  );
}

export function isTerminalRevisionAllowed(value: string) {
  return (
    value.length > 0 &&
    value.length <= maximumTerminalRevisionCharacters &&
    terminalRevisionPattern.test(value) &&
    (value.length < maximumTerminalRevisionCharacters ||
      value <= maximumTerminalRevision)
  );
}

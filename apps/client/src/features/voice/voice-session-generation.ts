export type VoiceSessionGeneration = {
  readonly realtime: number;
  readonly scopeKey: string;
};

export const isCurrentVoiceSessionGeneration = (
  current: undefined | VoiceSessionGeneration,
  expected: VoiceSessionGeneration,
): boolean =>
  current?.realtime === expected.realtime &&
  current.scopeKey === expected.scopeKey;

export const guardVoiceSessionCallback =
  <TArguments extends readonly unknown[]>(
    current: () => undefined | VoiceSessionGeneration,
    expected: VoiceSessionGeneration,
    callback: (...arguments_: TArguments) => void,
  ): ((...arguments_: TArguments) => void) =>
  (...arguments_) => {
    if (isCurrentVoiceSessionGeneration(current(), expected))
      callback(...arguments_);
  };

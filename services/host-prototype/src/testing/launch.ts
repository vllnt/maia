const encoder = new TextEncoder();

const u16 = (value: number): number[] => [value >> 8, value % 256];
const u32 = (value: number): number[] => [
  ...u16(value >>> 16),
  ...u16(value % 65_536),
];
const u64 = (value: number): number[] => [...u32(0), ...u32(value)];
const string16 = (value: string): number[] => {
  const bytes = encoder.encode(value);
  return [...u16(bytes.byteLength), ...bytes];
};
const string32 = (value: string): number[] => {
  const bytes = encoder.encode(value);
  return [...u32(bytes.byteLength), ...bytes];
};

/** A LAUNCH payload for Linux x64, tier 3, the layout the Node writes. */
export const launchPayload = (
  executable: string,
  arguments_: readonly string[],
  options: {
    readonly environment?: Readonly<Record<string, string>>;
    readonly tier?: number;
  } = {},
): Uint8Array =>
  Uint8Array.from([
    ...u16(3),
    ...u16(options.tier ?? 3),
    ...u64(60_000),
    ...u64(1_073_741_824),
    ...u32(64),
    ...u64(60_000),
    ...u16(0),
    ...u16(0),
    ...string32(executable),
    ...string32("/"),
    ...u16(arguments_.length),
    ...arguments_.flatMap(string32),
    ...u16(Object.keys(options.environment ?? {}).length),
    ...Object.entries(options.environment ?? {}).flatMap(([key, value]) => [
      ...string16(key),
      ...string32(value),
    ]),
    ...u32(16_384),
    ...u32(65_536),
    ...u32(262_144),
  ]);

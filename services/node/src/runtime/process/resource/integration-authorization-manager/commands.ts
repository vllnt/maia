import { createHash } from "node:crypto";

export const nowIso = (): string => new Date().toISOString();

const hashedSuffix = (value: string): string =>
  createHash("sha256").update(value).digest("hex").slice(0, 48);

export const commandIdFor = (phase: string, seed: string): string =>
  `ia.${phase}.${hashedSuffix(seed)}`;

export const requestDigestFor = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

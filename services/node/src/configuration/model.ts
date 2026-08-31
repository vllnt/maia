import type { MaiaConfigDocument, MaiaConfigVersion } from "@maiaos/protocol";

export type ConfigurationTrust = "default" | "operation" | "project" | "user";

export type ConfigurationSource = {
  readonly bytes: number;
  readonly digest: string;
  readonly path: string;
  readonly trust: Exclude<ConfigurationTrust, "default" | "operation">;
};

export type ConfigurationProvenance = {
  readonly priority: number;
  readonly sourceDigest: string;
  readonly sourcePath: string;
  readonly sourcePointer: string;
  readonly trust: ConfigurationTrust;
};

export type ResolvedConfiguration = {
  readonly activeProfile: string;
  readonly digest: string;
  readonly provenance: Readonly<
    Record<string, readonly ConfigurationProvenance[]>
  >;
  readonly sources: readonly ConfigurationSource[];
  readonly value: MaiaConfigDocument;
  readonly version: MaiaConfigVersion;
};

export type ConfigurationResolutionInput = {
  readonly canonicalUserRoot: string;
  readonly explicitProfile?: string;
  readonly operationOverrides?: MaiaConfigDocument;
  readonly projectRoot?: string;
  readonly userAliases?: readonly string[];
};

export type ParsedConfigurationFile = ConfigurationSource & {
  readonly document: MaiaConfigDocument;
};

export type UserConfigurationDestination =
  | { readonly kind: "base" }
  | { readonly kind: "profile"; readonly profile: string };

export type ConfigurationWriteInput = {
  readonly canonicalUserRoot: string;
  readonly contents: string;
  readonly destination: UserConfigurationDestination;
  readonly expectedDigest?: string;
};

export type ConfigurationWriteReceipt = {
  readonly backupId?: string;
  readonly bytes: number;
  readonly committedAt: string;
  readonly digest: string;
  readonly previousDigest?: string;
  readonly relativePath: string;
  readonly version: MaiaConfigVersion;
};

export type ConfigurationBackup = {
  readonly bytes: number;
  readonly createdAt: string;
  readonly digest: string;
  readonly id: string;
  readonly relativePath: string;
  readonly version: MaiaConfigVersion;
};

export type ConfigurationRestoreInput = {
  readonly backupId: string;
  readonly canonicalUserRoot: string;
  readonly expectedDigest?: string;
};

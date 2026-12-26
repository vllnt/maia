export type WindowsNativeBuildMetadata = {
  readonly artifact: {
    readonly bytes: number;
    readonly path: string;
    readonly sha256: string;
  };
  readonly protocolVersion: 3;
  readonly releaseQualified: false;
  readonly targetTriple: "win32-x64";
};

export function buildWindowsProcessHost(
  outputPath: string,
): Promise<WindowsNativeBuildMetadata>;

export function buildWindowsProcessHostFixture(
  outputPath: string,
): Promise<{ readonly path: string; readonly sha256: string }>;

export function buildWindowsCommandLineFixture(
  outputPath: string,
): Promise<{ readonly path: string; readonly sha256: string }>;

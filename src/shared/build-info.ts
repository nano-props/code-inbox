export interface BuildInfo {
  version: string
  commit: string | null
}

export function formatBuildInfo({ version, commit }: BuildInfo): string {
  return commit ? `${version} (${commit})` : version
}

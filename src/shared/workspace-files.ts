export interface WorkspaceFile {
  path: string
  name: string
  kind: 'directory' | 'file' | 'link'
}

export interface WorkspaceFileList {
  nodes: WorkspaceFile[]
  truncated: boolean
}

export interface WorkspaceFileTextPreview {
  text: string
  truncated: boolean
}

export function workspaceFilesPath(id: string) {
  return '/workspaces/' + encodeURIComponent(id) + '/files'
}

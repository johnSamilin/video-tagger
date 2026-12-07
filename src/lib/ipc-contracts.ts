export interface ApiResult {
  success: boolean;
  error?: string;
}

export const IPC_CHANNELS = {
  selectRoot: 'vt:select-root',
  getConfig: 'vt:get-config',
  scan: 'vt:scan',
  loadSidecar: 'vt:load-sidecar',
  saveSidecar: 'vt:save-sidecar',
  buildRegistry: 'vt:build-registry',
  renameTag: 'vt:rename-tag',
  deleteTag: 'vt:delete-tag',
  prepareMedia: 'vt:prepare-media',
  openFolder: 'vt:open-folder',
  bulkTag: 'vt:bulk-tag',
  trashVideos: 'vt:trash-videos',
  selectDestination: 'vt:select-destination',
  transferMedia: 'vt:transfer-media',
  findDuplicates: 'vt:find-duplicates',
  exportSearch: 'vt:export-search',
  exportProgress: 'vt:export-progress',
} as const;

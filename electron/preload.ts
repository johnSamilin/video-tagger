import { contextBridge, ipcRenderer } from 'electron';

const api = {
  selectRoot: (options?: { temporary?: boolean }) =>
    ipcRenderer.invoke('vt:select-root', options),
  getConfig: () => ipcRenderer.invoke('vt:get-config'),
  scan: (rootPath: string) => ipcRenderer.invoke('vt:scan', rootPath),
  loadSidecar: (videoPath: string) => ipcRenderer.invoke('vt:load-sidecar', videoPath),
  saveSidecar: (videoPath: string, sidecar: unknown) =>
    ipcRenderer.invoke('vt:save-sidecar', videoPath, sidecar),
  buildRegistry: (rootPath: string) => ipcRenderer.invoke('vt:build-registry', rootPath),
  renameTag: (rootPath: string, oldName: string, newName: string) =>
    ipcRenderer.invoke('vt:rename-tag', rootPath, oldName, newName),
  deleteTag: (rootPath: string, tagName: string) =>
    ipcRenderer.invoke('vt:delete-tag', rootPath, tagName),
  prepareMedia: (videoPath: string) => ipcRenderer.invoke('vt:prepare-media', videoPath),
  openFolder: (videoPath: string) => ipcRenderer.invoke('vt:open-folder', videoPath),
  onOpenFolder: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('vt:menu-open-folder', listener);
    return () => ipcRenderer.removeListener('vt:menu-open-folder', listener);
  },
  bulkTag: (videoPaths: string[], tagNames: string[], mode: 'add' | 'remove') =>
    ipcRenderer.invoke('vt:bulk-tag', videoPaths, tagNames, mode),
  trashVideos: (videoPaths: string[]) => ipcRenderer.invoke('vt:trash-videos', videoPaths),
  selectDestination: () => ipcRenderer.invoke('vt:select-destination'),
  transferMedia: (
    rootPath: string,
    videoPaths: string[],
    destinationPath: string,
    mode: 'copy' | 'move',
    preserveFolders: boolean,
  ) => ipcRenderer.invoke('vt:transfer-media', rootPath, videoPaths, destinationPath, mode, preserveFolders),
  findDuplicates: (rootPath: string) => ipcRenderer.invoke('vt:find-duplicates', rootPath),
  onFindDuplicates: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('vt:menu-find-duplicates', listener);
    return () => ipcRenderer.removeListener('vt:menu-find-duplicates', listener);
  },
  exportSearch: (opts: {
    rootPath: string;
    query: string;
    mode: 'video' | 'kdenlive-new' | 'kdenlive-existing';
    canvas?: string | null;
    title?: string;
  }) => ipcRenderer.invoke('vt:export-search', opts),
  onExportProgress: (cb: (phase: string, progress: number) => void) => {
    const listener = (_e: unknown, data: { phase: string; progress: number }) =>
      cb(data.phase, data.progress);
    ipcRenderer.on('vt:export-progress', listener);
    return () => ipcRenderer.removeListener('vt:export-progress', listener);
  },
};

contextBridge.exposeInMainWorld('electronAPI', api);

export type ElectronAPI = typeof api;

import type { ApiResult } from './lib/ipc-contracts';
import type { MediaTransferMode, Sidecar, TagTreeNode, VideoNode } from './types';
import type { ExportMode, ExportResult } from '../shared/export';

export interface ElectronAPI {
  selectRoot(options?: {
    temporary?: boolean;
  }): Promise<ApiResult & { path?: string; temporary?: boolean }>;
  getConfig(): Promise<ApiResult & { rootPath?: string | null }>;
  scan(rootPath: string): Promise<ApiResult & { tree?: VideoNode }>;
  loadSidecar(videoPath: string): Promise<ApiResult & { sidecar?: Sidecar | null }>;
  saveSidecar(videoPath: string, sidecar: Sidecar): Promise<ApiResult>;
  buildRegistry(
    rootPath: string,
  ): Promise<ApiResult & { tags?: TagTreeNode[]; index?: Record<string, string[]> }>;
  renameTag(rootPath: string, oldName: string, newName: string): Promise<ApiResult>;
  deleteTag(rootPath: string, tagName: string): Promise<ApiResult>;
  prepareMedia(
    videoPath: string,
  ): Promise<
    ApiResult & {
      url?: string;
      status?: 'ready' | 'transcoding' | 'error';
      progress?: number;
    }
  >;
  openFolder(videoPath: string): Promise<ApiResult>;
  onOpenFolder(cb: () => void): () => void;
  bulkTag(
    videoPaths: string[],
    tagNames: string[],
    mode: 'add' | 'remove',
  ): Promise<ApiResult>;
  trashVideos(videoPaths: string[]): Promise<ApiResult>;
  selectDestination(): Promise<ApiResult & { path?: string }>;
  transferMedia(
    rootPath: string,
    videoPaths: string[],
    destinationPath: string,
    mode: MediaTransferMode,
    preserveFolders: boolean,
  ): Promise<ApiResult>;
  findDuplicates(rootPath: string): Promise<ApiResult & { count?: number }>;
  onFindDuplicates(cb: () => void): () => void;
  exportSearch(opts: {
    rootPath: string;
    query: string;
    mode: ExportMode;
    canvas?: string | null;
    title?: string;
  }): Promise<ExportResult>;
  onExportProgress(cb: (phase: string, progress: number) => void): () => void;
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}

export {};

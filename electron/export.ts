import { app } from 'electron';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import * as crypto from 'crypto';
import { spawn } from 'child_process';
import ffmpegBin from 'ffmpeg-static';
import ffprobe from '@ffprobe-installer/ffprobe';

import type { Sidecar } from '../shared/types';
import { parseQuery, runQuery } from '../shared/query';
import {
  basename,
  buildKdenliveProjectModel,
  buildKdenliveXml,
  buildMatches,
  chooseCanvas,
  collectPositiveTags,
  flattenVideos,
  injectAssetsIntoKdenlive,
  secToFrame,
  type AssetRef,
  type Canvas,
  type ExportOptions,
  type ExportResult,
  type ProbeInfo,
  type VideoMatch,
} from '../shared/export';
import { loadSidecar } from './sidecar-store';
import { scanRoot } from './scanner';

interface FullProbe extends ProbeInfo {
  hasAudio: boolean;
}

// Resolve ffmpeg/ffprobe binaries (dev: node_modules; packaged: resources/).
function resolveBinary(name: string, devPath: string): string {
  if (!app.isPackaged) return devPath;
  const bundled = path.join(process.resourcesPath, name);
  if (fs.existsSync(bundled)) return bundled;
  return devPath.replace('app.asar', 'app.asar.unpacked');
}

const ffmpegPath = resolveBinary('ffmpeg', ffmpegBin);
const ffprobePath = resolveBinary('ffprobe', ffprobe.path);

function probeVideo(videoPath: string): Promise<FullProbe> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffprobePath, [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_entries',
      'stream=codec_type,width,height,r_frame_rate:format=duration',
      videoPath,
    ]);
    let out = '';
    let err = '';
    proc.stdout.on('data', (d: Buffer) => (out += d.toString()));
    proc.stderr.on('data', (d: Buffer) => (err += d.toString()));
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(err.trim() || 'ffprobe failed'));
        return;
      }
      try {
        const data = JSON.parse(out);
        const streams: Array<Record<string, unknown>> = data.streams ?? [];
        const video = streams.find((s) => s.codec_type === 'video');
        const hasAudio = streams.some((s) => s.codec_type === 'audio');
        const duration = parseFloat(String(data.format?.duration ?? '0'));
        const width = parseInt(String(video?.width ?? '0'), 10) || 0;
        const height = parseInt(String(video?.height ?? '0'), 10) || 0;
        const [num, den] = String(video?.r_frame_rate ?? '25/1')
          .split('/')
          .map(Number);
        const fps = den ? num / den : 25;
        resolve({
          duration: Number.isFinite(duration) ? duration : 0,
          width,
          height,
          fps: Number.isFinite(fps) && fps > 0 ? fps : 25,
          hasAudio,
        });
      } catch (e) {
        reject(e as Error);
      }
    });
  });
}

function runFfmpeg(
  args: string[],
  totalSeconds: number,
  onProgress?: (progress: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args);
    let errBuf = '';
    proc.stderr.on('data', (d: Buffer) => {
      const s = d.toString();
      errBuf += s;
      const m = /time=(\d+):(\d+):(\d+\.?\d*)/.exec(s);
      if (m && totalSeconds > 0) {
        const sec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
        onProgress?.(Math.min(0.99, sec / totalSeconds));
      }
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) {
        onProgress?.(1);
        resolve();
      } else {
        reject(new Error(errBuf.trim().slice(-2000) || 'ffmpeg failed'));
      }
    });
  });
}

async function gatherMatches(
  rootPath: string,
  query: string,
): Promise<{ matches: VideoMatch[]; probes: Map<string, FullProbe> }> {
  const tree = await scanRoot(rootPath);
  const videos = flattenVideos(tree);

  const sidecarByVideo = new Map<string, Sidecar>();
  const index: Record<string, string[]> = {};
  for (const videoPath of videos) {
    const sidecar = await loadSidecar(videoPath);
    sidecarByVideo.set(videoPath, sidecar);
    for (const tag of Object.keys(sidecar.tags)) {
      if (!index[tag]) index[tag] = [];
      index[tag].push(videoPath);
    }
  }

  const matched = runQuery(query, index, videos);
  const positiveTags = collectPositiveTags(parseQuery(query));
  const matches = buildMatches(matched, sidecarByVideo, positiveTags);

  const probes = new Map<string, FullProbe>();
  for (const vm of matches) {
    if (probes.has(vm.videoPath)) continue;
    try {
      probes.set(vm.videoPath, await probeVideo(vm.videoPath));
    } catch {
      probes.set(vm.videoPath, { duration: 0, width: 0, height: 0, fps: 25, hasAudio: false });
    }
  }
  return { matches, probes };
}

// Mode 1 — concatenate matching segments into a single re-encoded video file.
async function exportToVideoFile(
  matches: VideoMatch[],
  probes: Map<string, FullProbe>,
  canvas: Canvas,
  outputPath: string,
  onProgress?: (progress: number) => void,
): Promise<void> {
  const segments = matches.flatMap((m) => m.segments);
  if (segments.length === 0) throw new Error('No matching segments to export');

  const { width: W, height: H, fps } = canvas;
  const inputs: string[] = [];
  const filters: string[] = [];
  const concatLabels: string[] = [];
  let total = 0;

  segments.forEach((s, i) => {
    const dur = Math.max(0.04, s.range.end - s.range.start);
    total += dur;
    inputs.push('-ss', String(s.range.start), '-t', String(dur), '-i', s.videoPath);
    filters.push(
      `[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,` +
        `pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=${fps},` +
        `setpts=PTS-STARTPTS[v${i}]`,
    );
    const hasAudio = probes.get(s.videoPath)?.hasAudio ?? false;
    if (hasAudio) {
      filters.push(`[${i}:a]aresample=48000,asetpts=N/SR/TB[a${i}]`);
    } else {
      // Synthesize silence of the right length so concat still gets an audio stream.
      filters.push(`[sil:a]atrim=0:${dur},aresample=48000,asetpts=N/SR/TB[a${i}]`);
    }
    concatLabels.push(`[v${i}][a${i}]`);
  });

  const needSilence = segments.some((s) => !(probes.get(s.videoPath)?.hasAudio ?? false));
  if (needSilence) {
    inputs.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000');
  }

  const filter =
    filters.join(';') +
    `;${concatLabels.join('')}concat=n=${segments.length}:v=1:a=1[vout][aout]`;

  await fsp.mkdir(path.dirname(outputPath), { recursive: true });
  // Keep the real extension so ffmpeg can infer the muxer (`.part` alone is not a format).
  const ext = path.extname(outputPath);
  const partPath = `${outputPath.slice(0, outputPath.length - ext.length)}.part${ext}`;
  const args = [
    '-hide_banner',
    '-y',
    ...inputs,
    '-filter_complex',
    filter,
    '-map',
    '[vout]',
    '-map',
    '[aout]',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-movflags',
    '+faststart',
    partPath,
  ];

  try {
    await runFfmpeg(args, total, onProgress);
    await fsp.rename(partPath, outputPath);
  } finally {
    await fsp.rm(partPath, { force: true }).catch(() => {});
  }
}

// Mode 2 — build a new Kdenlive project.
async function exportKdenliveNew(
  matches: VideoMatch[],
  probes: Map<string, FullProbe>,
  outputPath: string,
  title: string,
  canvasSpec?: string | null,
): Promise<void> {
  const canvas = chooseCanvas([...probes.values()], canvasSpec);
  const model = buildKdenliveProjectModel(matches, probes, {
    title,
    canvas,
    uuid: crypto.randomUUID(),
  });
  const xml = buildKdenliveXml(model);
  await fsp.mkdir(path.dirname(outputPath), { recursive: true });
  const tmp = `${outputPath}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmp, xml, 'utf-8');
  await fsp.rename(tmp, outputPath);
}

// Mode 3 — import assets into an existing Kdenlive project (no timeline changes).
async function exportKdenliveExisting(
  matches: VideoMatch[],
  probes: Map<string, FullProbe>,
  projectPath: string,
): Promise<void> {
  const xml = await fsp.readFile(projectPath, 'utf-8');
  const seen = new Set<string>();
  const assets: AssetRef[] = [];
  for (const vm of matches) {
    if (seen.has(vm.videoPath)) continue;
    seen.add(vm.videoPath);
    const probe = probes.get(vm.videoPath);
    const fps = probe?.fps || 25;
    const outFrame = Math.max(0, secToFrame(probe?.duration ?? 0, fps) - 1);
    assets.push({ resource: vm.videoPath, clipName: basename(vm.videoPath), outFrame });
  }
  const result = injectAssetsIntoKdenlive(xml, assets);
  const tmp = `${projectPath}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmp, result, 'utf-8');
  await fsp.rename(tmp, projectPath);
}

export async function exportSearch(opts: ExportOptions): Promise<ExportResult> {
  const progress = opts.onProgress ?? ((): void => {});
  try {
    progress('scan', 0);
    const { matches, probes } = await gatherMatches(opts.rootPath, opts.query);
    const matchedSegments = matches.reduce((n, m) => n + m.segments.length, 0);

    if (matches.length === 0 || matchedSegments === 0) {
      return {
        success: false,
        matchedVideos: matches.length,
        matchedSegments,
        error: 'No matching segments for the current query',
      };
    }

    switch (opts.mode) {
      case 'video': {
        if (!opts.outputPath) throw new Error('outputPath is required for video export');
        const canvas = chooseCanvas([...probes.values()], opts.canvas);
        await exportToVideoFile(matches, probes, canvas, opts.outputPath, (p) =>
          progress('render', p),
        );
        return {
          success: true,
          matchedVideos: matches.length,
          matchedSegments,
          outputPath: opts.outputPath,
        };
      }
      case 'kdenlive-new': {
        if (!opts.outputPath) throw new Error('outputPath is required for kdenlive-new export');
        progress('build', 0.5);
        await exportKdenliveNew(
          matches,
          probes,
          opts.outputPath,
          opts.title ?? 'Video Tagger Export',
          opts.canvas,
        );
        return {
          success: true,
          matchedVideos: matches.length,
          matchedSegments,
          outputPath: opts.outputPath,
        };
      }
      case 'kdenlive-existing': {
        if (!opts.projectPath) throw new Error('projectPath is required for kdenlive-existing export');
        progress('build', 0.5);
        await exportKdenliveExisting(matches, probes, opts.projectPath);
        return {
          success: true,
          matchedVideos: matches.length,
          matchedSegments,
          outputPath: opts.projectPath,
        };
      }
    }
  } catch (err) {
    return {
      success: false,
      matchedVideos: 0,
      matchedSegments: 0,
      error: (err as Error).message,
    };
  }
}

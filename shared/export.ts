import type { QueryNode } from './query';
import type { Sidecar, TimeRange, VideoNode } from './types';

/**
 * Pure, IO-free logic for exporting search results.
 *
 * Three export modes are supported (see plans/video-tagger-export-plan.md):
 *   1. video             — concatenate matching segments into a new file (ffmpeg).
 *   2. kdenlive-new      — build a new Kdenlive project (Gen 5 / kdenlive 23.04+).
 *   3. kdenlive-existing — inject the matching assets into an existing project.
 *
 * Everything in this module is deterministic string/data manipulation so it can be
 * unit-tested without electron or ffmpeg. The IO/ffmpeg orchestration lives in
 * electron/export.ts.
 */

// ---------------------------------------------------------------------------
// Matching segments
// ---------------------------------------------------------------------------

export interface SegmentMatch {
  videoPath: string;
  tag: string;
  range: TimeRange;
}

export interface VideoMatch {
  videoPath: string;
  segments: SegmentMatch[];
}

/** Leaf tags of a query that are NOT under a `not` branch. These contribute segments. */
export function collectPositiveTags(node: QueryNode, into: Set<string> = new Set()): Set<string> {
  switch (node.type) {
    case 'tag':
      into.add(node.name);
      break;
    case 'and':
    case 'or':
      collectPositiveTags(node.left, into);
      collectPositiveTags(node.right, into);
      break;
    case 'not':
      // A negated tag filters videos but never contributes segments.
      break;
  }
  return into;
}

/** Flatten a VideoNode tree into a list of file paths (deterministic order). */
export function flattenVideos(node: VideoNode): string[] {
  const out: string[] = [];
  const walk = (n: VideoNode): void => {
    if (!n.isDirectory) {
      out.push(n.path);
      return;
    }
    for (const child of n.children) walk(child);
  };
  walk(node);
  return out;
}

/**
 * Build the per-video list of matching segments.
 *
 * For every video that satisfies the query we take the UNION of the ranges of all
 * positively-mentioned tags (agreed semantics for composite queries).
 */
export function buildMatches(
  matchedVideos: Iterable<string>,
  sidecarByVideo: ReadonlyMap<string, Sidecar>,
  positiveTags: Iterable<string>,
): VideoMatch[] {
  const tags = [...positiveTags].sort();
  const result: VideoMatch[] = [];
  for (const videoPath of [...matchedVideos].sort()) {
    const sidecarTags = sidecarByVideo.get(videoPath)?.tags ?? {};
    const segments: SegmentMatch[] = [];
    for (const tag of tags) {
      const ranges = sidecarTags[tag];
      if (!ranges) continue;
      for (const range of ranges) segments.push({ videoPath, tag, range });
    }
    segments.sort((a, b) => a.range.start - b.range.start || a.tag.localeCompare(b.tag));
    result.push({ videoPath, segments });
  }
  return result;
}

// ---------------------------------------------------------------------------
// Ranges / coverage
// ---------------------------------------------------------------------------

/** Merge overlapping or adjacent ranges (used to detect full-file coverage). */
export function mergeRanges(ranges: TimeRange[], eps = 1e-6): TimeRange[] {
  if (ranges.length === 0) return [];
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const out: TimeRange[] = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i++) {
    const last = out[out.length - 1];
    const cur = sorted[i];
    if (cur.start <= last.end + eps) {
      last.end = Math.max(last.end, cur.end);
    } else {
      out.push({ ...cur });
    }
  }
  return out;
}

/**
 * A file is "fully covered" when its matching segments tile the whole duration
 * with no gaps. Such files are laid out consecutively on a single track; files
 * with gaps get one track per tag (mirroring the video-tagger timeline lanes).
 */
export function isFullyCovered(ranges: TimeRange[], duration: number, eps = 0.05): boolean {
  if (duration <= 0) return false;
  const merged = mergeRanges(ranges);
  return merged.length === 1 && merged[0].start <= eps && merged[0].end >= duration - eps;
}

// ---------------------------------------------------------------------------
// Canvas / profile / time helpers
// ---------------------------------------------------------------------------

export interface ProbeInfo {
  duration: number;
  width: number;
  height: number;
  fps: number;
}

export interface Canvas {
  width: number;
  height: number;
  fps: number;
}

/** Parse "1920x1080@25" / "1080x1920" into a Canvas, or null when invalid. */
export function parseCanvas(spec: string): Canvas | null {
  const m = /^(\d+)x(\d+)(?:@([\d.]+))?$/.exec(spec.trim());
  if (!m) return null;
  const width = parseInt(m[1], 10);
  const height = parseInt(m[2], 10);
  const fps = m[3] ? parseFloat(m[3]) : 25;
  if (!width || !height || !fps) return null;
  return { width, height, fps };
}

/**
 * Choose the output canvas. Explicit spec wins; otherwise pick the dominant
 * orientation (horizontal 16:9 vs vertical 9:16) by total duration of the probes,
 * so mixed vertical/horizontal sources normalise onto one canvas.
 */
export function chooseCanvas(probes: ProbeInfo[], explicit?: string | null): Canvas {
  if (explicit) {
    const c = parseCanvas(explicit);
    if (c) return c;
  }
  let horizDur = 0;
  let vertDur = 0;
  let horizFps = 0;
  let vertFps = 0;
  for (const p of probes) {
    const dur = p.duration > 0 ? p.duration : 1;
    if (p.width > 0 && p.height > 0 && p.width < p.height) {
      vertDur += dur;
      if (!vertFps) vertFps = p.fps;
    } else {
      horizDur += dur;
      if (!horizFps) horizFps = p.fps;
    }
  }
  if (horizDur === 0 && vertDur === 0) return { width: 1920, height: 1080, fps: 25 };
  if (vertDur > horizDur) return { width: 1080, height: 1920, fps: vertFps || 25 };
  return { width: 1920, height: 1080, fps: horizFps || 25 };
}

/** Rationalise a floating fps into the common NTSC/integer rates kdenlive expects. */
export function fpsRational(fps: number): [number, number] {
  const candidates: Array<[number, number, number]> = [
    [23.976, 24000, 1001],
    [29.97, 30000, 1001],
    [59.94, 60000, 1001],
    [47.952, 48000, 1001],
  ];
  for (const [v, num, den] of candidates) {
    if (Math.abs(fps - v) < 0.02) return [num, den];
  }
  const n = Math.max(1, Math.round(fps || 25));
  return [n, 1];
}

export function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

export function secToFrame(sec: number, fps: number): number {
  return Math.max(0, Math.round(sec * fps));
}

export function basename(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

export function xmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// ---------------------------------------------------------------------------
// Kdenlive project model + XML (Generation 5, kdenlive 23.04+, doc version 1.1)
// ---------------------------------------------------------------------------

export interface KdenliveProducer {
  id: string; // "producer0"
  kdenliveId: number; // unique kdenlive:id, links bin clip <-> timeline entries
  resource: string; // absolute path
  clipName: string;
  outFrame: number; // last frame index (round(duration*fps) - 1)
}

export interface KdenliveClipEntry {
  producerId: string;
  kdenliveId: number;
  inFrame: number;
  outFrame: number; // inclusive
}

export interface KdenliveTrack {
  name: string;
  clips: KdenliveClipEntry[];
}

export interface KdenliveProfile {
  description: string;
  width: number;
  height: number;
  frameRateNum: number;
  frameRateDen: number;
  displayAspectNum: number;
  displayAspectDen: number;
}

export interface KdenliveProjectModel {
  title: string;
  profile: KdenliveProfile;
  producers: KdenliveProducer[];
  tracks: KdenliveTrack[];
  totalFrames: number;
  uuid: string; // sequence uuid
}

/**
 * Build the project model from matches + probe info.
 *
 * Track layout rule (agreed): a file whose matching segments fully cover it goes
 * onto a single shared "Full clips" track (consecutive); otherwise each tag gets
 * its own track. Within a track, clips are appended back-to-back (compact edit).
 */
export function buildKdenliveProjectModel(
  matches: VideoMatch[],
  probes: ReadonlyMap<string, ProbeInfo>,
  opts: { title: string; canvas: Canvas; uuid: string },
): KdenliveProjectModel {
  const [frNum, frDen] = fpsRational(opts.canvas.fps);
  const fps = frNum / frDen;

  const producers: KdenliveProducer[] = [];
  const producerIdByPath = new Map<string, string>();
  const kdenliveIdByPath = new Map<string, number>();
  let nextKdenliveId = 2;

  for (const vm of matches) {
    if (producerIdByPath.has(vm.videoPath)) continue;
    const id = `producer${producers.length}`;
    const duration = probes.get(vm.videoPath)?.duration ?? 0;
    const outFrame = Math.max(0, Math.round(duration * fps) - 1);
    producers.push({
      id,
      kdenliveId: nextKdenliveId,
      resource: vm.videoPath,
      clipName: basename(vm.videoPath),
      outFrame,
    });
    producerIdByPath.set(vm.videoPath, id);
    kdenliveIdByPath.set(vm.videoPath, nextKdenliveId);
    nextKdenliveId++;
  }

  const fullClips: KdenliveClipEntry[] = [];
  const tagClips = new Map<string, KdenliveClipEntry[]>();

  for (const vm of matches) {
    const producerId = producerIdByPath.get(vm.videoPath);
    const kdenliveId = kdenliveIdByPath.get(vm.videoPath);
    if (!producerId || kdenliveId === undefined) continue;
    const duration = probes.get(vm.videoPath)?.duration ?? 0;
    const fully = isFullyCovered(
      vm.segments.map((s) => s.range),
      duration,
    );

    const toEntry = (r: TimeRange): KdenliveClipEntry => {
      const inFrame = secToFrame(r.start, fps);
      const outFrame = Math.max(inFrame, secToFrame(r.end, fps) - 1);
      return { producerId, kdenliveId, inFrame, outFrame };
    };

    if (fully) {
      for (const s of vm.segments) fullClips.push(toEntry(s.range));
    } else {
      for (const s of vm.segments) {
        const list = tagClips.get(s.tag) ?? [];
        list.push(toEntry(s.range));
        tagClips.set(s.tag, list);
      }
    }
  }

  const tracks: KdenliveTrack[] = [];
  if (fullClips.length > 0) tracks.push({ name: 'Full clips', clips: fullClips });
  for (const tag of [...tagClips.keys()].sort()) {
    tracks.push({ name: tag, clips: tagClips.get(tag) ?? [] });
  }

  let totalFrames = 0;
  for (const t of tracks) {
    let len = 0;
    for (const c of t.clips) len += c.outFrame - c.inFrame + 1;
    totalFrames = Math.max(totalFrames, len);
  }
  totalFrames = Math.max(totalFrames, 1);

  const g = gcd(opts.canvas.width, opts.canvas.height);
  const profile: KdenliveProfile = {
    description: `${opts.canvas.width}x${opts.canvas.height} ${frNum}/${frDen}`,
    width: opts.canvas.width,
    height: opts.canvas.height,
    frameRateNum: frNum,
    frameRateDen: frDen,
    displayAspectNum: opts.canvas.width / g,
    displayAspectDen: opts.canvas.height / g,
  };

  return { title: opts.title, profile, producers, tracks, totalFrames, uuid: opts.uuid };
}

/**
 * Serialise a project model to Kdenlive Gen-5 XML.
 *
 * Structure (see kdenlive dev-docs/fileformat.md):
 *   profile -> black_track producer -> clip producers -> track playlists ->
 *   per-track tractors -> sequence tractor (kdenlive:uuid) -> main_bin playlist
 *   (clips + sequence) -> final project tractor (kdenlive:projectTractor).
 *
 * in/out/length are written as integer frame positions, which MLT parses natively.
 */
export function buildKdenliveXml(m: KdenliveProjectModel): string {
  const p = m.profile;
  const total = Math.max(0, m.totalFrames);
  const trackCount = m.tracks.length;
  const seqId = `tractor${trackCount + 1}`;
  const projId = `tractor${trackCount + 2}`;
  const L: string[] = [];

  L.push(`<?xml version='1.0' encoding='utf-8'?>`);
  L.push(
    `<mlt LC_NUMERIC="C" version="7.24.0" root="/" title="${xmlEscape(m.title)}" producer="main_bin">`,
  );
  L.push(
    `  <profile description="${xmlEscape(p.description)}" width="${p.width}" height="${p.height}" ` +
      `progressive="1" sample_aspect_num="1" sample_aspect_den="1" ` +
      `display_aspect_num="${p.displayAspectNum}" display_aspect_den="${p.displayAspectDen}" ` +
      `frame_rate_num="${p.frameRateNum}" frame_rate_den="${p.frameRateDen}" colorspace="709"/>`,
  );

  // Built-in background track producer.
  L.push(`  <producer id="black_track" in="0" out="${total}">`);
  L.push(`    <property name="length">${total + 1}</property>`);
  L.push(`    <property name="resource">black</property>`);
  L.push(`    <property name="aspect_ratio">1</property>`);
  L.push(`    <property name="mlt_service">color</property>`);
  L.push(`    <property name="set.test_audio">0</property>`);
  L.push(`  </producer>`);

  // Source clip producers (= imported assets).
  for (const pr of m.producers) {
    L.push(`  <producer id="${pr.id}" in="0" out="${pr.outFrame}">`);
    L.push(`    <property name="resource">${xmlEscape(pr.resource)}</property>`);
    L.push(`    <property name="seekable">1</property>`);
    L.push(`    <property name="mlt_service">avformat-novalidate</property>`);
    L.push(`    <property name="kdenlive:clipname">${xmlEscape(pr.clipName)}</property>`);
    L.push(`    <property name="kdenlive:folderid">-1</property>`);
    L.push(`    <property name="kdenlive:id">${pr.kdenliveId}</property>`);
    L.push(`  </producer>`);
  }

  // Playlists: playlist0 = black track, playlist1..N = timeline tracks.
  L.push(`  <playlist id="playlist0">`);
  L.push(`    <entry producer="black_track" in="0" out="${total}"/>`);
  L.push(`  </playlist>`);
  m.tracks.forEach((t, i) => {
    L.push(`  <playlist id="playlist${i + 1}">`);
    for (const c of t.clips) {
      L.push(`    <entry producer="${c.producerId}" in="${c.inFrame}" out="${c.outFrame}">`);
      L.push(`      <property name="kdenlive:id">${c.kdenliveId}</property>`);
      L.push(`    </entry>`);
    }
    L.push(`  </playlist>`);
  });

  // Per-track tractors (each kdenlive track is a tractor wrapping its playlist).
  L.push(`  <tractor id="tractor0" in="0" out="${total}">`);
  L.push(`    <property name="kdenlive:trackheight">67</property>`);
  L.push(`    <track hide="audio" producer="playlist0"/>`);
  L.push(`  </tractor>`);
  m.tracks.forEach((_t, i) => {
    L.push(`  <tractor id="tractor${i + 1}" in="0" out="${total}">`);
    L.push(`    <property name="kdenlive:trackheight">67</property>`);
    L.push(`    <property name="kdenlive:timeline_active">1</property>`);
    L.push(`    <track hide="audio" producer="playlist${i + 1}"/>`);
    L.push(`  </tractor>`);
  });

  // Sequence tractor (holds all tracks; identified by kdenlive:uuid).
  L.push(`  <tractor id="${seqId}" in="0" out="${total}">`);
  L.push(`    <property name="kdenlive:uuid">${xmlEscape(m.uuid)}</property>`);
  L.push(`    <property name="kdenlive:sequenceproperty.audioChannels">2</property>`);
  L.push(`    <track hide="audio" producer="tractor0"/>`);
  for (let i = 0; i < trackCount; i++) {
    L.push(`    <track hide="audio" producer="tractor${i + 1}"/>`);
  }
  L.push(`  </tractor>`);

  // Project bin: global settings + every clip + the sequence.
  L.push(`  <playlist id="main_bin">`);
  L.push(`    <property name="kdenlive:docproperties.version">1.1</property>`);
  L.push(`    <property name="kdenlive:docproperties.profile">${xmlEscape(p.description)}</property>`);
  L.push(`    <property name="kdenlive:docproperties.audioChannels">2</property>`);
  L.push(`    <property name="kdenlive:docproperties.disablepreview">0</property>`);
  L.push(`    <property name="kdenlive:docproperties.enableproxy">0</property>`);
  L.push(`    <property name="kdenlive:docproperties.generateproxy">0</property>`);
  L.push(`    <property name="kdenlive:docproperties.proxyquality">0</property>`);
  L.push(`    <property name="xml_retain">1</property>`);
  for (const pr of m.producers) {
    L.push(`    <entry producer="${pr.id}" in="0" out="${pr.outFrame}"/>`);
  }
  L.push(`    <entry producer="${seqId}" in="0" out="${total}"/>`);
  L.push(`  </playlist>`);

  // Final wrapper tractor: the sequence melt/kdenlive plays by default.
  L.push(`  <tractor id="${projId}" in="0" out="${total}">`);
  L.push(`    <property name="kdenlive:projectTractor">1</property>`);
  L.push(`    <track producer="${seqId}" in="0" out="${total}"/>`);
  L.push(`  </tractor>`);

  L.push(`</mlt>`);
  return L.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Mode 3 — inject assets into an existing project
// ---------------------------------------------------------------------------

export interface AssetRef {
  resource: string;
  clipName: string;
  outFrame: number;
}

function maxIdNumber(xml: string, re: RegExp): number {
  let max = -1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const n = parseInt(m[1], 10);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return max;
}

/**
 * Add the given assets to an existing Kdenlive project without touching its
 * timeline: new <producer> elements plus matching <entry> elements in main_bin.
 * Pure string surgery (no new dependencies); existing resources are skipped.
 */
export function injectAssetsIntoKdenlive(xml: string, assets: AssetRef[]): string {
  const maxProducer = maxIdNumber(xml, /id="producer(\d+)"/g);
  const maxKdenliveId = Math.max(1, maxIdNumber(xml, /name="kdenlive:id">(\d+)</g));

  const existing = new Set<string>();
  const resRe = /<property name="resource">([^<]*)<\/property>/g;
  let rm: RegExpExecArray | null;
  while ((rm = resRe.exec(xml)) !== null) existing.add(rm[1]);

  let num = maxProducer + 1;
  let kid = maxKdenliveId + 1;
  const newProducers: string[] = [];
  const newEntries: string[] = [];

  for (const a of assets) {
    if (existing.has(a.resource) || existing.has(xmlEscape(a.resource))) continue;
    const id = `producer${num++}`;
    const k = kid++;
    newProducers.push(
      `  <producer id="${id}" in="0" out="${a.outFrame}">\n` +
        `    <property name="resource">${xmlEscape(a.resource)}</property>\n` +
        `    <property name="seekable">1</property>\n` +
        `    <property name="mlt_service">avformat-novalidate</property>\n` +
        `    <property name="kdenlive:clipname">${xmlEscape(a.clipName)}</property>\n` +
        `    <property name="kdenlive:folderid">-1</property>\n` +
        `    <property name="kdenlive:id">${k}</property>\n` +
        `  </producer>`,
    );
    newEntries.push(`    <entry producer="${id}" in="0" out="${a.outFrame}"/>`);
  }

  if (newProducers.length === 0) return xml;

  let result = xml;

  // 1) Bin entries go inside the main_bin playlist, before its closing tag.
  const binOpen = result.indexOf('<playlist id="main_bin"');
  if (binOpen !== -1) {
    const binClose = result.indexOf('</playlist>', binOpen);
    if (binClose !== -1) {
      result = result.slice(0, binClose) + newEntries.join('\n') + '\n' + result.slice(binClose);
    }
  }

  // 2) Producers go before the first playlist (early <mlt> children).
  const firstPlaylist = result.indexOf('<playlist');
  const insertAt = firstPlaylist !== -1 ? firstPlaylist : result.indexOf('</mlt>');
  if (insertAt !== -1) {
    result = result.slice(0, insertAt) + newProducers.join('\n') + '\n' + result.slice(insertAt);
  }

  return result;
}

// ---------------------------------------------------------------------------
// Public export API types (shared between main process and renderer)
// ---------------------------------------------------------------------------

export type ExportMode = 'video' | 'kdenlive-new' | 'kdenlive-existing';

export interface ExportOptions {
  rootPath: string;
  query: string;
  mode: ExportMode;
  /** Target file for modes 'video' and 'kdenlive-new'. */
  outputPath?: string;
  /** Existing .kdenlive for mode 'kdenlive-existing'. */
  projectPath?: string;
  /** Optional "WxH@fps" override for the output canvas / project profile. */
  canvas?: string | null;
  title?: string;
  onProgress?: (phase: string, progress: number) => void;
}

export interface ExportResult {
  success: boolean;
  matchedVideos: number;
  matchedSegments: number;
  outputPath?: string;
  error?: string;
}

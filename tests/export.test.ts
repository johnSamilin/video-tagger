import { describe, it, expect } from 'vitest';
import { parseQuery } from '../shared/query';
import type { Sidecar, TimeRange } from '../shared/types';
import {
  buildKdenliveProjectModel,
  buildKdenliveXml,
  buildMatches,
  chooseCanvas,
  collectPositiveTags,
  injectAssetsIntoKdenlive,
  isFullyCovered,
  mergeRanges,
  xmlEscape,
  type ProbeInfo,
  type VideoMatch,
} from '../shared/export';

function sidecar(tags: Record<string, [number, number][]>): Sidecar {
  const out: Record<string, TimeRange[]> = {};
  for (const [tag, ranges] of Object.entries(tags)) {
    out[tag] = ranges.map(([start, end]) => ({ start, end }));
  }
  return { version: 1, tags: out };
}

describe('collectPositiveTags', () => {
  it('collects and/or leaves but skips not branches', () => {
    const tags = collectPositiveTags(parseQuery('family and travel or (funny and not hidden)'));
    expect([...tags].sort()).toEqual(['family', 'funny', 'travel']);
  });
});

describe('buildMatches', () => {
  it('unions segments of positively mentioned tags for matched videos', () => {
    const sidecars = new Map<string, Sidecar>([
      ['a.mp4', sidecar({ funny: [[10, 20]], travel: [[30, 40]], other: [[0, 5]] })],
      ['b.mp4', sidecar({ funny: [[1, 2]] })],
    ]);
    const matches = buildMatches(['b.mp4', 'a.mp4'], sidecars, ['funny', 'travel']);
    // sorted by videoPath
    expect(matches.map((m) => m.videoPath)).toEqual(['a.mp4', 'b.mp4']);
    expect(matches[0].segments.map((s) => [s.tag, s.range.start, s.range.end])).toEqual([
      ['funny', 10, 20],
      ['travel', 30, 40],
    ]);
    expect(matches[1].segments).toHaveLength(1);
  });
});

describe('mergeRanges / isFullyCovered', () => {
  it('merges overlapping and adjacent ranges', () => {
    const merged = mergeRanges([
      { start: 5, end: 10 },
      { start: 0, end: 6 },
      { start: 20, end: 25 },
    ]);
    expect(merged).toEqual([
      { start: 0, end: 10 },
      { start: 20, end: 25 },
    ]);
  });

  it('detects full coverage only when segments tile the whole file', () => {
    expect(isFullyCovered([{ start: 0, end: 60 }], 60)).toBe(true);
    expect(
      isFullyCovered(
        [
          { start: 0, end: 30 },
          { start: 30, end: 60 },
        ],
        60,
      ),
    ).toBe(true);
    expect(isFullyCovered([{ start: 5, end: 60 }], 60)).toBe(false);
    expect(isFullyCovered([{ start: 0, end: 50 }], 60)).toBe(false);
    expect(isFullyCovered([], 60)).toBe(false);
  });
});

describe('chooseCanvas', () => {
  const horiz: ProbeInfo = { duration: 10, width: 1920, height: 1080, fps: 25 };
  const vert: ProbeInfo = { duration: 10, width: 1080, height: 1920, fps: 30 };

  it('honours an explicit canvas spec', () => {
    expect(chooseCanvas([horiz], '720x1280@24')).toEqual({ width: 720, height: 1280, fps: 24 });
  });

  it('picks the dominant orientation by total duration', () => {
    expect(chooseCanvas([horiz, vert, { ...vert, duration: 5 }])).toEqual({
      width: 1080,
      height: 1920,
      fps: 30,
    });
    expect(chooseCanvas([horiz, horiz, vert])).toEqual({ width: 1920, height: 1080, fps: 25 });
  });

  it('falls back to 1080p25 with no probes', () => {
    expect(chooseCanvas([])).toEqual({ width: 1920, height: 1080, fps: 25 });
  });
});

describe('buildKdenliveProjectModel', () => {
  const canvas = { width: 1920, height: 1080, fps: 25 };

  it('puts fully covered files on one track and splits partial files per tag', () => {
    const matches: VideoMatch[] = [
      {
        videoPath: '/v/full.mp4',
        segments: [{ videoPath: '/v/full.mp4', tag: 'whole', range: { start: 0, end: 40 } }],
      },
      {
        videoPath: '/v/part.mp4',
        segments: [
          { videoPath: '/v/part.mp4', tag: 'funny', range: { start: 4, end: 8 } },
          { videoPath: '/v/part.mp4', tag: 'travel', range: { start: 20, end: 24 } },
        ],
      },
    ];
    const probes = new Map<string, ProbeInfo>([
      ['/v/full.mp4', { duration: 40, width: 1920, height: 1080, fps: 25 }],
      ['/v/part.mp4', { duration: 60, width: 1920, height: 1080, fps: 25 }],
    ]);
    const model = buildKdenliveProjectModel(matches, probes, {
      title: 'T',
      canvas,
      uuid: 'UUID-1',
    });

    expect(model.producers.map((p) => p.clipName)).toEqual(['full.mp4', 'part.mp4']);
    expect(model.tracks.map((t) => t.name)).toEqual(['Full clips', 'funny', 'travel']);
    expect(model.tracks[0].clips).toHaveLength(1);
    // 4s at 25fps -> in=100, out=199
    expect(model.tracks[1].clips[0]).toMatchObject({ inFrame: 100, outFrame: 199 });
    expect(model.tracks[2].clips[0]).toMatchObject({ inFrame: 500, outFrame: 599 });
    expect(model.totalFrames).toBe(1000); // 40s full clip
  });
});

describe('buildKdenliveXml', () => {
  const canvas = { width: 1920, height: 1080, fps: 25 };

  function sampleXml() {
    const matches: VideoMatch[] = [
      {
        videoPath: '/v/a & b.mp4',
        segments: [{ videoPath: '/v/a & b.mp4', tag: 'funny', range: { start: 4, end: 8 } }],
      },
    ];
    const probes = new Map<string, ProbeInfo>([
      ['/v/a & b.mp4', { duration: 60, width: 1920, height: 1080, fps: 25 }],
    ]);
    const model = buildKdenliveProjectModel(matches, probes, {
      title: 'My Project',
      canvas,
      uuid: 'abc-123',
    });
    return buildKdenliveXml(model);
  }

  it('emits the Gen-5 skeleton', () => {
    const xml = sampleXml();
    expect(xml).toContain(`<?xml version='1.0' encoding='utf-8'?>`);
    expect(xml).toContain('producer="main_bin"');
    expect(xml).toContain('<profile');
    expect(xml).toContain('<producer id="black_track"');
    expect(xml).toContain('<producer id="producer0"');
    expect(xml).toContain('<playlist id="main_bin">');
    expect(xml).toContain('kdenlive:projectTractor');
    expect(xml).toContain('<property name="kdenlive:uuid">abc-123</property>');
  });

  it('escapes special characters in paths and titles', () => {
    const xml = sampleXml();
    expect(xml).toContain('/v/a &amp; b.mp4');
    expect(xml).toContain('title="My Project"');
    expect(xmlEscape(`a<b>&"'`)).toBe('a&lt;b&gt;&amp;&quot;&apos;');
  });

  it('lists every clip and the sequence in main_bin', () => {
    const xml = sampleXml();
    const bin = xml.slice(xml.indexOf('<playlist id="main_bin"'), xml.indexOf('</mlt>'));
    expect(bin).toContain('<entry producer="producer0"');
    expect(bin).toContain('<entry producer="tractor2"'); // sequence tractor
  });

  it('produces balanced playlist/tractor tags', () => {
    const xml = sampleXml();
    const openPlaylists = (xml.match(/<playlist /g) ?? []).length;
    const closePlaylists = (xml.match(/<\/playlist>/g) ?? []).length;
    const openTractors = (xml.match(/<tractor /g) ?? []).length;
    const closeTractors = (xml.match(/<\/tractor>/g) ?? []).length;
    expect(openPlaylists).toBe(closePlaylists);
    expect(openTractors).toBe(closeTractors);
  });
});

describe('injectAssetsIntoKdenlive', () => {
  const existing = [
    `<?xml version='1.0' encoding='utf-8'?>`,
    `<mlt producer="main_bin">`,
    `  <profile frame_rate_num="25"/>`,
    `  <producer id="producer0" in="0" out="100">`,
    `    <property name="resource">/v/old.mp4</property>`,
    `    <property name="kdenlive:id">2</property>`,
    `  </producer>`,
    `  <playlist id="playlist0"><entry producer="producer0" in="0" out="100"/></playlist>`,
    `  <playlist id="main_bin">`,
    `    <entry producer="producer0" in="0" out="100"/>`,
    `  </playlist>`,
    `</mlt>`,
  ].join('\n');

  it('adds new producers and bin entries, continuing the id sequence', () => {
    const out = injectAssetsIntoKdenlive(existing, [
      { resource: '/v/new.mp4', clipName: 'new.mp4', outFrame: 250 },
    ]);
    expect(out).toContain('<producer id="producer1"');
    expect(out).toContain('<property name="resource">/v/new.mp4</property>');
    expect(out).toContain('<property name="kdenlive:id">3</property>');
    expect(out).toContain('<entry producer="producer1" in="0" out="250"/>');
    // timeline playlist untouched
    expect(out).toContain('<playlist id="playlist0"><entry producer="producer0" in="0" out="100"/></playlist>');
  });

  it('is a no-op when the resource already exists', () => {
    const out = injectAssetsIntoKdenlive(existing, [
      { resource: '/v/old.mp4', clipName: 'old.mp4', outFrame: 100 },
    ]);
    expect(out).toBe(existing);
  });
});

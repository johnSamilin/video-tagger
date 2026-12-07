import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import ffprobeInstaller from '@ffprobe-installer/ffprobe';
import { setupFixtures, launchApp } from './helpers';

// End-to-end coverage for the export feature (plans/video-tagger-export-plan.md):
//   mode 2 — new Kdenlive project, mode 1 — concatenated video, mode 3 — into existing project.

const ffprobePath = (ffprobeInstaller as { path: string }).path;

function probeDuration(file: string): number {
  const r = spawnSync(
    ffprobePath,
    [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      file,
    ],
    { encoding: 'utf-8' },
  );
  const d = parseFloat((r.stdout ?? '').trim());
  return Number.isFinite(d) ? d : -1;
}

// A minimal but structurally valid Gen-5 skeleton to inject assets into (mode 3).
const MINIMAL_KDENLIVE = `<?xml version='1.0' encoding='utf-8'?>
<mlt LC_NUMERIC="C" version="7.24.0" root="/" title="Existing" producer="main_bin">
  <profile description="HD 1080p 25 fps" width="1920" height="1080" progressive="1" sample_aspect_num="1" sample_aspect_den="1" display_aspect_num="16" display_aspect_den="9" frame_rate_num="25" frame_rate_den="1" colorspace="709"/>
  <producer id="producer0" in="0" out="100">
    <property name="resource">/existing/old.mp4</property>
    <property name="kdenlive:clipname">old.mp4</property>
    <property name="kdenlive:id">2</property>
  </producer>
  <playlist id="playlist0"><entry producer="producer0" in="0" out="100"/></playlist>
  <playlist id="main_bin">
    <property name="xml_retain">1</property>
    <entry producer="producer0" in="0" out="100"/>
  </playlist>
</mlt>
`;

async function waitForTree(page: import('@playwright/test').Page) {
  await expect(page.locator('[data-testid="video-row"][data-name="clip-b.mp4"]')).toBeVisible();
}

test.describe('Video Tagger export e2e', () => {
  test('exports search results to a new Kdenlive project', async () => {
    const fx = setupFixtures();
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-export-'));
    const outFile = path.join(outDir, 'project.kdenlive');
    const { app, page } = await launchApp(fx.dir);
    try {
      await waitForTree(page);
      await app.evaluate(({ dialog }, target) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
      }, outFile);

      // Export is disabled until there is a query.
      await expect(page.getByTestId('export-button')).toBeDisabled();
      await page.getByTestId('query-input').fill('family');
      await expect(page.getByTestId('export-button')).toBeEnabled();

      await page.getByTestId('export-button').click();
      await page.getByTestId('export-kdenlive-new').click();

      await expect.poll(() => fs.existsSync(outFile), { timeout: 20_000 }).toBe(true);
      const xml = fs.readFileSync(outFile, 'utf-8');

      // Gen-5 skeleton markers.
      expect(xml).toContain('producer="main_bin"');
      expect(xml).toContain('<producer id="black_track"');
      expect(xml).toContain('kdenlive:projectTractor');
      expect(xml).toContain('<property name="kdenlive:uuid">');
      // Both matching assets imported.
      expect(xml).toContain('<producer id="producer0"');
      expect(xml).toContain('<producer id="producer1"');
      expect(xml).toContain(fx.clipB);
      expect(xml).toContain(fx.clipC);
      // main_bin lists both clips plus the sequence tractor.
      const bin = xml.slice(xml.indexOf('<playlist id="main_bin"'), xml.indexOf('</mlt>'));
      expect((bin.match(/<entry /g) ?? []).length).toBe(3);

      await expect(page.getByTestId('export-status')).toContainText('exported');
    } finally {
      await app.close();
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  });

  test('exports matching segments to a concatenated video file', async () => {
    const fx = setupFixtures();
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-export-'));
    const outFile = path.join(outDir, 'result.mp4');
    const { app, page } = await launchApp(fx.dir);
    try {
      await waitForTree(page);
      await app.evaluate(({ dialog }, target) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
      }, outFile);

      // travel: clip-b [3,4] (1s) + clip-d [1,2] (1s) => ~2s output.
      await page.getByTestId('query-input').fill('travel');
      await page.getByTestId('export-button').click();
      await page.getByTestId('export-video').click();

      await expect.poll(() => fs.existsSync(outFile), { timeout: 90_000 }).toBe(true);
      const duration = probeDuration(outFile);
      expect(duration).toBeGreaterThan(1.5);
      expect(duration).toBeLessThan(3.5);
      await expect(page.getByTestId('export-status')).toContainText('exported');
    } finally {
      await app.close();
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  });

  test('imports matching assets into an existing Kdenlive project', async () => {
    const fx = setupFixtures();
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-export-'));
    const projFile = path.join(outDir, 'existing.kdenlive');
    fs.writeFileSync(projFile, MINIMAL_KDENLIVE);
    const { app, page } = await launchApp(fx.dir);
    try {
      await waitForTree(page);
      await app.evaluate(({ dialog }, target) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
      }, projFile);

      await page.getByTestId('query-input').fill('family');
      await page.getByTestId('export-button').click();
      await page.getByTestId('export-kdenlive-existing').click();

      await expect
        .poll(() => {
          const xml = fs.readFileSync(projFile, 'utf-8');
          return xml.includes(fx.clipB) && xml.includes(fx.clipC);
        }, { timeout: 20_000 })
        .toBe(true);

      const xml = fs.readFileSync(projFile, 'utf-8');
      // Pre-existing content and timeline are preserved.
      expect(xml).toContain('/existing/old.mp4');
      expect(xml).toContain('<playlist id="playlist0"><entry producer="producer0" in="0" out="100"/></playlist>');
      // New assets appended with continued ids.
      expect(xml).toContain('<producer id="producer1"');
      expect(xml).toContain('<producer id="producer2"');
      expect(xml).toContain('<property name="kdenlive:id">3</property>');
      expect(xml).toContain('<property name="kdenlive:id">4</property>');
      // Two new bin entries added (old one preserved) => 3 total in main_bin.
      const bin = xml.slice(xml.indexOf('<playlist id="main_bin"'), xml.indexOf('</mlt>'));
      expect((bin.match(/<entry /g) ?? []).length).toBe(3);

      await expect(page.getByTestId('export-status')).toContainText('exported');
    } finally {
      await app.close();
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  });
});

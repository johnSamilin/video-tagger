# Video Tagger

A desktop app (Electron + React) for annotating your video library: mark interesting moments
with tags and time ranges, search by tags, and export the results — as a ready-made video file
or a Kdenlive project.

Annotations are stored **next to the videos** in JSON sidecar files (`filename.tags.json`) —
the source files are never modified.

## Features

### 🏷 Tagging
- Video and audio playback; "awkward" containers (mkv, etc.) are transparently remuxed via ffmpeg.
- One-click range marking: **START / STOP** during playback (for several tags at once).
- Double-click a tag to mark the whole file; ranges can be edited and deleted.
- Timeline with a lane per tag — all marks visible at a glance.
- Hierarchical tags (`family/birthday`), rename and delete a tag across all files at once.
- Bulk tagging: select files and apply tags in one action.

### 🔍 Search
- Queries with boolean logic and parentheses: `family and travel`, `(a or b) and not c`, tags with spaces.
- "Untagged" filter — show files without any tags yet.
- Duplicate detection (by name and size) with automatic `duplicates/…` tagging.

### 📦 Exporting Search Results
- **Video file** — concatenate all matching segments into a single MP4 (vertical and horizontal
  videos are automatically normalized to a common canvas).
- **New Kdenlive project** — assets imported, segments laid out on tracks (fully covered files
  go back-to-back, partial ones get a track per tag).
- **Existing Kdenlive project** — import the matching assets only, timeline untouched.

### 🗂 Library
- File tree of the selected folder; "temporary" folder without changing the saved one.
- Copy / move videos together with their sidecars to another folder, preserving the structure.
- Delete files to trash.
- Two themes: GNOME and Teenage Engineering.

## Getting Started

```bash
npm install
npm run dev:electron   # development (watch build of main + vite + electron)
npm start              # run the built app
npm test               # unit tests (vitest)
npm run test:e2e       # e2e (playwright + electron)
npm run make           # packaging (electron-forge)
```

## Stack

Electron · React 18 · MobX · Vite · TypeScript · ffmpeg (bundled) · Vitest · Playwright.

Pure logic (search, export, Kdenlive XML generation) lives in `shared/` and is covered by unit
tests; file system and ffmpeg work lives in `electron/`.

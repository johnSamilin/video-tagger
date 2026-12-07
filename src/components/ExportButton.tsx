import { useEffect, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { query as queryStore, videoTree } from '../stores';
import { getNativeAPI } from '../lib/nativeBridge';
import type { ExportMode } from '../../shared/export';

const OPTIONS: { mode: ExportMode; label: string; title: string }[] = [
  {
    mode: 'video',
    label: 'Video file…',
    title: 'Concatenate all matching segments into a new MP4',
  },
  {
    mode: 'kdenlive-new',
    label: 'New Kdenlive project…',
    title: 'Create a Kdenlive project: import assets and lay segments out on tracks',
  },
  {
    mode: 'kdenlive-existing',
    label: 'Into existing Kdenlive…',
    title: 'Import matching assets into an existing Kdenlive project (no timeline changes)',
  },
];

export const ExportButton = observer(() => {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const api = getNativeAPI();
  const rootPath = videoTree.rootPath;
  const q = queryStore.query.trim();
  const enabled = Boolean(api) && Boolean(rootPath) && q.length > 0 && !busy;

  useEffect(() => {
    if (!api) return;
    return api.onExportProgress((phase, progress) => {
      setStatus(`${phase} ${Math.round(progress * 100)}%`);
    });
  }, [api]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  const run = async (mode: ExportMode) => {
    if (!api || !rootPath) return;
    setOpen(false);
    setBusy(true);
    setError(null);
    setStatus('preparing…');
    try {
      const res = await api.exportSearch({ rootPath, query: q, mode });
      if (res.success) {
        setStatus(`${res.matchedSegments} segments / ${res.matchedVideos} videos exported`);
      } else {
        setStatus(null);
        if (res.error) setError(res.error);
      }
    } catch (e) {
      setStatus(null);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="export-wrap" ref={wrapRef}>
      <button
        className="btn small"
        data-testid="export-button"
        disabled={!enabled}
        title={enabled ? 'Export the current search results' : 'Run a search with at least one tag first'}
        onClick={() => setOpen((v) => !v)}
      >
        {busy ? 'Exporting…' : 'Export ▾'}
      </button>
      {open && enabled && (
        <div className="export-menu" data-testid="export-menu">
          {OPTIONS.map((o) => (
            <button
              key={o.mode}
              className="export-menu-item"
              data-testid={`export-${o.mode}`}
              title={o.title}
              onClick={() => void run(o.mode)}
            >
              {o.label}
            </button>
          ))}
        </div>
      )}
      {status && (
        <span className="query-count" data-testid="export-status">
          {status}
        </span>
      )}
      {error && (
        <span className="query-error" data-testid="export-error">
          {error}
        </span>
      )}
    </div>
  );
});

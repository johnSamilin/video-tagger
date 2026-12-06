import { useState } from 'react';
import { observer } from 'mobx-react-lite';
import { videoTree } from '../stores';
import { THEMES, getTheme, setTheme } from '../lib/theme';

export const HeaderBar = observer(() => {
  const [theme, setThemeState] = useState(getTheme());

  return (
    <header className="header">
      <div className="brand">Video Tagger</div>
      <button
        className="btn primary"
        title="Choose a root folder and remember it for next launch"
        onClick={() => videoTree.selectRoot()}
      >
        Open root folder…
      </button>
      <button
        className="btn"
        data-testid="temp-root-button"
        title="Work with another folder until the app is closed; the saved root folder is restored on next launch"
        onClick={() => videoTree.selectRoot(true)}
      >
        Temp folder…
      </button>
      <div className="root-path">
        {videoTree.rootIsTemporary && (
          <span className="temp-badge" data-testid="temp-badge" title="Temporary root folder — not saved">
            TEMP
          </span>
        )}
        {videoTree.rootPath ?? 'No root selected'}
      </div>
      <select
        className="theme-select"
        data-testid="theme-select"
        value={theme}
        onChange={(e) => {
          const id = e.target.value;
          setTheme(id);
          setThemeState(id);
        }}
        title="Theme"
      >
        {THEMES.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </select>
    </header>
  );
});

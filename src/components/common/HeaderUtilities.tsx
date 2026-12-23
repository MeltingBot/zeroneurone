import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Keyboard, BookOpen, Github, Coffee, MoreVertical } from 'lucide-react';
import { LanguageSwitcher } from './LanguageSwitcher';
import { useThemeToggle } from './useThemeToggle';
import { usePlugins } from '../../plugins/usePlugins';

/**
 * The right end of a page's header, as a dossier's: theme, shortcuts (when the page has some), documentation,
 * GitHub, Ko-fi (an overflow menu on small screens), the header plugins (when asked) and the language.
 */
export function HeaderUtilities({ onShortcuts, plugins = false }: { onShortcuts?: () => void; plugins?: boolean }) {
  const { t } = useTranslation('pages');
  const { Icon: ThemeIcon, labelKey: themeLabelKey, toggle: toggleThemeMode } = useThemeToggle();
  const headerPlugins = usePlugins('header:right');
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const headerMenuRef = useRef<HTMLDivElement>(null);

  // Close the overflow menu on a click outside
  useEffect(() => {
    if (!headerMenuOpen) return;
    const handler = (e: MouseEvent) => {
      if (headerMenuRef.current && !headerMenuRef.current.contains(e.target as Node)) setHeaderMenuOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [headerMenuOpen]);

  return (
    <>
    {/* Secondary buttons — visible on large screens */}
    <div className="hidden lg:flex items-center gap-1">
      <div className="w-px h-4 bg-border-default mx-0.5" />
      {/* Dark mode toggle */}
      <button
        onClick={toggleThemeMode}
        className="p-1.5 text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary rounded transition-colors"
        title={t(`dossier.viewToolbar.${themeLabelKey}`)}
      >
        <ThemeIcon size={14} />
      </button>
      {onShortcuts && (
        <button
          onClick={onShortcuts}
          className="p-1.5 text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary rounded"
          title={`${t('dossier.header.shortcuts')} (?)`}
        >
          <Keyboard size={14} />
        </button>
      )}
      <a
        href="https://doc.zeroneurone.com"
        target="_blank"
        rel="noopener noreferrer"
        className="p-1.5 text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary rounded"
        title={t('dossier.header.documentation')}
      >
        <BookOpen size={14} />
      </a>
      <a
        href="https://github.com/MeltingBot/zeroneurone"
        target="_blank"
        rel="noopener noreferrer"
        className="p-1.5 text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary rounded"
        title="GitHub"
      >
        <Github size={14} />
      </a>
      <a
        href="https://ko-fi.com/yannpilpre"
        target="_blank"
        rel="noopener noreferrer"
        className="p-1.5 text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary rounded"
        title={t('dossier.header.supportKofi')}
      >
        <Coffee size={14} />
      </a>
    </div>

    {/* Overflow menu — visible on small screens only */}
    <div className="relative lg:hidden" ref={headerMenuRef}>
      <button
        onClick={() => setHeaderMenuOpen(v => !v)}
        className="p-1.5 text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary rounded transition-colors"
        title={t('dossier.header.more', 'Plus')}
      >
        <MoreVertical size={14} />
      </button>
      {headerMenuOpen && (
        <div className="absolute right-0 top-full mt-1 bg-bg-primary border border-border-default rounded shadow-lg z-50 py-1 min-w-[180px]">
          <button
            onClick={() => { toggleThemeMode(); setHeaderMenuOpen(false); }}
            className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-text-secondary hover:bg-bg-tertiary"
          >
            <ThemeIcon size={14} />
            {t(`dossier.viewToolbar.${themeLabelKey}`)}
          </button>
          <div className="h-px bg-border-default my-1" />
          {onShortcuts && (
            <button
              onClick={() => { onShortcuts(); setHeaderMenuOpen(false); }}
              className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-text-secondary hover:bg-bg-tertiary"
            >
              <Keyboard size={14} />
              {t('dossier.header.shortcuts')}
            </button>
          )}
          <a
            href="https://doc.zeroneurone.com"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 px-3 py-1.5 text-xs text-text-secondary hover:bg-bg-tertiary"
            onClick={() => setHeaderMenuOpen(false)}
          >
            <BookOpen size={14} />
            {t('dossier.header.documentation')}
          </a>
          <a
            href="https://github.com/MeltingBot/zeroneurone"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 px-3 py-1.5 text-xs text-text-secondary hover:bg-bg-tertiary"
            onClick={() => setHeaderMenuOpen(false)}
          >
            <Github size={14} />
            GitHub
          </a>
          <a
            href="https://ko-fi.com/yannpilpre"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 px-3 py-1.5 text-xs text-text-secondary hover:bg-bg-tertiary"
            onClick={() => setHeaderMenuOpen(false)}
          >
            <Coffee size={14} />
            {t('dossier.header.supportKofi')}
          </a>
        </div>
      )}
    </div>

    {plugins && headerPlugins.map((PluginComponent, i) => <PluginComponent key={`hp-${i}`} />)}

    <LanguageSwitcher size="sm" />
    </>
  );
}

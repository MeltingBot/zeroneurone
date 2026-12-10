import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { PanelRightClose } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { IconButton } from '../common';

const MIN_WIDTH = 280;
const MAX_WIDTH = 640;
const DEFAULT_WIDTH = 360;
const WIDTH_STORAGE_KEY = 'zeroneurone:datalake-panel-width';

export interface DataLakePanelTab {
  id: string;
  label: string;
  icon: LucideIcon;
  /** A dot on the tab: something of it acts on the table (a query) */
  badge?: boolean;
  /** Kept mounted while another tab shows (its state lives on); otherwise rendered only when shown */
  keepMounted?: boolean;
  content: ReactNode;
}

function storedWidth(): number {
  try {
    const n = parseInt(localStorage.getItem(WIDTH_STORAGE_KEY) ?? '', 10);
    if (n >= MIN_WIDTH && n <= MAX_WIDTH) return n;
  } catch {
    // No storage here: the default
  }
  return DEFAULT_WIDTH;
}

/**
 * The side panel of a DataLake's page, as a dossier's (SidePanel): icon tabs in its header (the open one
 * with its name), a width set by dragging its left edge and kept on this device, folded into a strip of
 * icons. A tab marked `keepMounted` stays mounted, hidden, while another shows, and while folded, once it
 * has been opened.
 */
export function DataLakeSidePanel({ tabs, active, onActive }: { tabs: DataLakePanelTab[]; active: string; onActive: (id: string) => void }) {
  const { t } = useTranslation('panels');
  const [collapsed, setCollapsed] = useState(false);
  const [width, setWidth] = useState(storedWidth);
  const [resizing, setResizing] = useState(false);
  const panelRef = useRef<HTMLElement>(null);
  // The tabs kept mounted once opened
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set([active]));
  const shown = opened.has(active) ? opened : new Set([...opened, active]);
  if (shown !== opened) setOpened(shown);

  const open = (id: string) => {
    onActive(id);
    setCollapsed(false);
  };

  const onResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setResizing(true);
  }, []);

  useEffect(() => {
    if (!resizing) return;
    const move = (e: MouseEvent) => {
      const right = panelRef.current?.getBoundingClientRect().right;
      if (right === undefined) return;
      setWidth(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, right - e.clientX)));
    };
    const up = () => {
      setResizing(false);
      setWidth((w) => {
        try {
          localStorage.setItem(WIDTH_STORAGE_KEY, String(w));
        } catch {
          // Not kept: the width holds for this page only
        }
        return w;
      });
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
    document.body.style.cursor = 'ew-resize';
    document.body.style.userSelect = 'none';
    return () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, [resizing]);

  const bodies = tabs
    .filter((tab) => tab.id === active || (tab.keepMounted && shown.has(tab.id)))
    .map((tab) => (
      <div key={tab.id} className={tab.id === active && !collapsed ? 'flex-1 min-h-0 flex flex-col' : 'hidden'} data-testid={`datalake-panel-${tab.id}`}>
        {tab.content}
      </div>
    ));

  // One tree folded or not: what is kept mounted (a query) is not mounted again by folding
  return (
    <aside
      ref={panelRef}
      className={`shrink-0 min-h-0 border-l border-border-default bg-bg-primary flex flex-col overflow-hidden relative ${collapsed ? 'w-12' : ''}`}
      style={collapsed ? undefined : { width: `${width}px` }}
      data-testid={collapsed ? 'datalake-side-collapsed' : 'datalake-side'}
    >
      {collapsed ? (
        <div className="flex flex-col items-center py-2 gap-1">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => open(tab.id)}
                title={tab.label}
                aria-label={tab.label}
                data-testid={`datalake-tab-${tab.id}`}
                className={`relative p-2 rounded transition-colors ${active === tab.id ? 'bg-accent/10 text-accent' : 'text-text-secondary hover:text-text-primary hover:bg-bg-secondary'}`}
              >
                <Icon size={18} />
                {tab.badge && <span className="absolute top-1 right-1 w-2 h-2 bg-accent rounded-full" />}
              </button>
            );
          })}
        </div>
      ) : (
        <>
          <div
            onMouseDown={onResizeStart}
            className={`absolute left-0 top-0 bottom-0 w-1 cursor-ew-resize hover:bg-accent/30 transition-colors z-10 ${resizing ? 'bg-accent/50' : ''}`}
            data-testid="datalake-side-resize"
          />
          <header className="border-b border-border-default shrink-0">
            <div className="flex items-center h-10 px-1">
              <div className="flex items-center gap-0.5 flex-1 min-w-0" role="tablist">
                {tabs.map((tab) => {
                  const Icon = tab.icon;
                  const isActive = active === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => onActive(tab.id)}
                      title={tab.label}
                      data-testid={`datalake-tab-${tab.id}`}
                      className={`relative shrink-0 flex items-center gap-1 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                        isActive ? 'bg-accent/10 text-accent px-2' : 'text-text-secondary hover:text-text-primary hover:bg-bg-secondary px-1.5'
                      }`}
                    >
                      <Icon size={14} />
                      {isActive && tab.label}
                      {tab.badge && <span className="w-1.5 h-1.5 bg-accent rounded-full" />}
                    </button>
                  );
                })}
              </div>
              <IconButton onClick={() => setCollapsed(true)} title={t('tabs.collapsePanel')} aria-label={t('tabs.collapsePanel')} data-testid="datalake-side-collapse">
                <PanelRightClose size={14} />
              </IconButton>
            </div>
          </header>
        </>
      )}
      {bodies}
    </aside>
  );
}

import { useState, useRef, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus, X, ChevronLeft, ChevronRight, ChevronDown, Check, Database } from 'lucide-react';
import { DropdownPortal } from '../common';
import { useTabStore, useDossierStore, useHistoryStore } from '../../stores';
import { ConfirmDeleteModal } from '../modals/ConfirmDeleteModal';
import { useProgressStore } from '../../stores/progressStore';
import type { TabId, DossierId } from '../../types';
import { useDossierMass } from '../../hooks/useDossierMass';
import { listReferentials } from '../../db/storageSelect';
import { DOSSIER_LAKE, sameTarget, type DataLakeTarget } from '../../utils/dataLakeTarget';

interface TabBarProps {
  dossierId: DossierId;
}

export function TabBar({ dossierId }: TabBarProps) {
  const { t } = useTranslation('pages');
  const tabs = useTabStore((s) => s.tabs);
  const activeTabId = useTabStore((s) => s.activeTabId);
  const setActiveTab = useTabStore((s) => s.setActiveTab);
  const extraTabIds = useTabStore((s) => s.extraTabIds);
  const toggleCombinedTab = useTabStore((s) => s.toggleCombinedTab);
  const createTab = useTabStore((s) => s.createTab);
  const addMembers = useTabStore((s) => s.addMembers);
  const renameTab = useTabStore((s) => s.renameTab);
  const deleteTab = useTabStore((s) => s.deleteTab);
  const reorderTab = useTabStore((s) => s.reorderTab);
  const elements = useDossierStore((s) => s.elements);
  const pushAction = useHistoryStore((s) => s.pushAction);
  // The DataLake: there as soon as the dossier has an imported mass
  const mass = useDossierMass(dossierId);
  const dataLake = useTabStore((s) => s.dataLake);
  const setDataLake = useTabStore((s) => s.setDataLake);
  // The dossier's DataLake left empty closes (not while its size is read)
  useEffect(() => {
    if (dataLake?.kind === 'dossier' && mass === null) setDataLake(null);
  }, [dataLake, mass, setDataLake]);
  // The referentials: offered beside the dossier's DataLake, by the same button (D3)
  const [referentials, setReferentials] = useState<{ id: string; name: string }[]>([]);
  const lakeButtonRef = useRef<HTMLButtonElement>(null);
  const [isLakeMenuOpen, setIsLakeMenuOpen] = useState(false);
  useEffect(() => {
    let cancelled = false;
    listReferentials()
      .then((rows) => { if (!cancelled) setReferentials(rows.map(({ id, name }) => ({ id, name }))); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [dossierId, isLakeMenuOpen]);

  const [editingTabId, setEditingTabId] = useState<TabId | null>(null);
  const [editValue, setEditValue] = useState('');
  const [contextMenu, setContextMenu] = useState<{ tabId: TabId; x: number; y: number } | null>(null);
  const [pendingDeleteTabId, setPendingDeleteTabId] = useState<TabId | null>(null);
  // Drag to reorder: the tab dragged and the one it would take the place of
  const [draggedTabId, setDraggedTabId] = useState<TabId | null>(null);
  const [dropTargetId, setDropTargetId] = useState<TabId | null>(null);
  const editInputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const listButtonRef = useRef<HTMLButtonElement>(null);
  const [isListOpen, setIsListOpen] = useState(false);
  // Tabs hidden past either edge of the strip
  const [overflow, setOverflow] = useState({ left: false, right: false });

  const updateOverflow = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setOverflow((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    updateOverflow();
    el.addEventListener('scroll', updateOverflow, { passive: true });
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateOverflow) : null;
    observer?.observe(el);
    // Its content too: tabs added, renamed or removed
    if (el.firstElementChild) observer?.observe(el.firstElementChild);
    return () => {
      el.removeEventListener('scroll', updateOverflow);
      observer?.disconnect();
    };
  }, [updateOverflow, tabs.length]);

  // The open tab stays in sight, whether chosen from the list or by any other way
  useEffect(() => {
    if (!activeTabId) return;
    const target = scrollRef.current?.querySelector(`[data-tab-id="${activeTabId}"]`);
    target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTabId]);

  useEffect(() => {
    if (!isListOpen) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsListOpen(false);
    };
    document.addEventListener('keydown', handleEsc);
    return () => document.removeEventListener('keydown', handleEsc);
  }, [isListOpen]);

  const scrollTabs = (direction: -1 | 1) => {
    const el = scrollRef.current;
    if (el) el.scrollBy({ left: direction * Math.max(120, el.clientWidth * 0.6), behavior: 'smooth' });
  };

  // A mouse wheel scrolls vertically: turned into a horizontal scroll of the strip
  const handleWheel = (e: React.WheelEvent) => {
    const el = scrollRef.current;
    if (!el || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    el.scrollLeft += e.deltaY;
  };

  // Changing what the view shows can take a moment on a large dossier: show
  // the activity bar first, let it paint (two frames), then switch, and drop
  // the bar once the new view has painted.
  const withActivity = (change: () => void) => {
    const progress = useProgressStore.getState();
    progress.start('view', 'activity.view');
    requestAnimationFrame(() => requestAnimationFrame(() => {
      try {
        change();
      } finally {
        requestAnimationFrame(() => useProgressStore.getState().end('view'));
      }
    }));
  };

  // Switch tab: setActiveTab keeps each tab's zoom and centre
  const switchTab = (tabId: TabId) => {
    if (tabId === activeTabId && extraTabIds.length === 0) return;
    withActivity(() => setActiveTab(tabId));
  };

  // Ctrl/Cmd+click: show the tab together with the open one, or stop
  const handleTabClick = (e: React.MouseEvent, tabId: TabId) => {
    // From "All" there is nothing to combine with: open it (viewport restored)
    if ((e.ctrlKey || e.metaKey) && activeTabId !== null) {
      withActivity(() => toggleCombinedTab(tabId));
      return;
    }
    switchTab(tabId);
  };

  const switchToAll = () => {
    if (activeTabId === null && !dataLake) return;
    withActivity(() => setActiveTab(null));
  };

  const openDataLake = (target: DataLakeTarget) => {
    setIsLakeMenuOpen(false);
    if (sameTarget(dataLake, target)) return;
    withActivity(() => setDataLake(target));
  };
  const shownReferential = dataLake?.kind === 'referential' ? referentials.find((r) => r.id === dataLake.id) : undefined;

  const allButton = (
    <button
      onClick={switchToAll}
      data-testid="tab-all"
      className={`px-2 h-6 text-xs rounded cursor-pointer select-none shrink-0 transition-colors ${
        activeTabId === null && !dataLake
          ? 'bg-bg-secondary text-text-primary font-medium border border-border-default'
          : 'text-text-secondary hover:text-text-primary hover:bg-bg-tertiary'
      }`}
    >
      {t('dossier.tabs.all')}
    </button>
  );

  const dataLakeButton = mass || referentials.length > 0 ? (
    <>
    <button
      ref={lakeButtonRef}
      // No referential: the dossier's DataLake at once, as before; else the choice
      onClick={() => (referentials.length === 0 ? openDataLake(DOSSIER_LAKE) : setIsLakeMenuOpen((open) => !open))}
      aria-haspopup={referentials.length > 0 ? 'menu' : undefined}
      aria-expanded={referentials.length > 0 ? isLakeMenuOpen : undefined}
      data-testid="tab-datalake"
      className={`flex items-center gap-1 px-2 h-6 text-xs rounded cursor-pointer select-none shrink-0 transition-colors ${
        dataLake
          ? 'bg-bg-secondary text-text-primary font-medium border border-border-default'
          : 'text-text-secondary hover:text-text-primary hover:bg-bg-tertiary'
      }`}
    >
      <Database size={12} />
      <span className="truncate max-w-[200px]">{shownReferential ? shownReferential.name : t('dossier.tabs.dataLake')}</span>
      {referentials.length > 0 && <ChevronDown size={12} />}
    </button>
    <DropdownPortal
      anchorRef={lakeButtonRef}
      isOpen={isLakeMenuOpen}
      onClose={() => setIsLakeMenuOpen(false)}
      className="py-1 min-w-[180px] max-h-[60vh] overflow-y-auto"
    >
      <div role="menu" data-testid="datalake-menu">
        {[...(mass ? [{ target: DOSSIER_LAKE, name: t('dossier.tabs.dataLakeOfDossier') }] : []),
          ...referentials.map((r) => ({ target: { kind: 'referential', id: r.id } as DataLakeTarget, name: r.name }))].map(({ target, name }) => (
          <button
            key={target.kind === 'referential' ? target.id : 'dossier'}
            role="menuitem"
            onClick={() => openDataLake(target)}
            data-testid={target.kind === 'referential' ? 'datalake-menu-referential' : 'datalake-menu-dossier'}
            className={`w-full flex items-center gap-2 px-3 py-1.5 text-xs text-left hover:bg-bg-tertiary ${
              sameTarget(dataLake, target) ? 'text-text-primary font-medium' : 'text-text-secondary'
            }`}
          >
            <span className="w-3 shrink-0">{sameTarget(dataLake, target) && <Check size={12} />}</span>
            <span className="truncate max-w-[240px]" title={name}>{name}</span>
          </button>
        ))}
      </div>
    </DropdownPortal>
    </>
  ) : null;

  const handleCreate = async () => {
    const isFirst = tabs.length === 0;
    const name = isFirst
      ? t('dossier.tabs.initialName')
      : t('dossier.tabs.defaultName', { n: tabs.length + 1 });
    const tab = await createTab(dossierId, name);

    // First tab: auto-populate with all existing elements
    if (isFirst && elements.length > 0) {
      await addMembers(tab.id, elements.map((el) => el.id));
    }

    switchTab(tab.id);
    // Auto-rename on creation
    setEditingTabId(tab.id);
    setEditValue(name);
  };

  const handleDoubleClick = (tabId: TabId, currentName: string) => {
    setEditingTabId(tabId);
    setEditValue(currentName);
  };

  const commitRename = () => {
    if (editingTabId && editValue.trim()) {
      renameTab(editingTabId, editValue.trim());
    }
    setEditingTabId(null);
  };

  // Dropped on another tab: take its place (after it when moving right,
  // before it when moving left). Orders are renumbered 0..n-1; only the tabs
  // whose rank changes are written.
  const handleDrop = (targetId: TabId) => {
    const draggedId = draggedTabId;
    setDraggedTabId(null);
    setDropTargetId(null);
    if (!draggedId || draggedId === targetId) return;
    const from = tabs.findIndex((tab) => tab.id === draggedId);
    const to = tabs.findIndex((tab) => tab.id === targetId);
    if (from < 0 || to < 0) return;
    const next = tabs.filter((tab) => tab.id !== draggedId);
    next.splice(to, 0, tabs[from]);
    next.forEach((tab, rank) => {
      if (tab.order !== rank) reorderTab(tab.id, rank);
    });
  };

  const handleContextMenu = (e: React.MouseEvent, tabId: TabId) => {
    e.preventDefault();
    setContextMenu({ tabId, x: e.clientX, y: e.clientY });
  };

  const confirmDeleteTab = async (tabId: TabId) => {
    const tab = tabs.find((t) => t.id === tabId);
    if (tab) {
      pushAction({
        type: 'delete-tab',
        undo: { snapshot: { ...tab } },
        redo: { snapshot: tab.id },
      });
    }
    deleteTab(tabId);
    setPendingDeleteTabId(null);
  };

  const handleDeleteFromContext = () => {
    if (contextMenu) {
      setPendingDeleteTabId(contextMenu.tabId);
    }
    setContextMenu(null);
  };

  const handleRenameFromContext = () => {
    if (contextMenu) {
      const tab = tabs.find((t) => t.id === contextMenu.tabId);
      if (tab) {
        setEditingTabId(tab.id);
        setEditValue(tab.name);
      }
    }
    setContextMenu(null);
  };

  // The DataLake (the dossier's mass or a referential) apart, at the bar's far end: not a view of the graph
  const lakeEnd = dataLakeButton ? (
    <div className="ml-auto flex items-center gap-0.5 pl-1 shrink-0 border-l border-border-default">
      {dataLakeButton}
    </div>
  ) : null;

  // No tabs: show minimal bar with just the "+" button
  if (tabs.length === 0) {
    return (
      <div className="flex items-center h-8 bg-bg-primary border-b border-border-default px-1 gap-0.5 shrink-0">
        {/* « All » when the DataLake is offered (the dossier's mass or a referential), to come back to the graph */}
        {dataLakeButton ? allButton : null}
        <button
          onClick={handleCreate}
          className="flex items-center gap-1 px-2 h-6 rounded text-xs text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary transition-colors"
          title={t('dossier.tabs.new')}
        >
          <Plus size={14} />
          <span>{t('dossier.tabs.new')}</span>
        </button>
        {lakeEnd}
      </div>
    );
  }

  return (
    <>
      <div className="flex items-center h-8 bg-bg-primary border-b border-border-default px-1 gap-0.5 shrink-0 overflow-hidden">
        {/* The "All" view next to the named tabs: views of the same graph; the DataLake, another
            source of data, apart at the far end */}
        {allButton}

        {/* Direct access to every tab, however many there are */}
        <button
          ref={listButtonRef}
          onClick={() => setIsListOpen((open) => !open)}
          className={`flex items-center justify-center w-5 h-6 rounded shrink-0 transition-colors ${
            isListOpen ? 'bg-bg-tertiary text-text-primary' : 'text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary'
          }`}
          title={t('dossier.tabs.list')}
          aria-label={t('dossier.tabs.list')}
          aria-haspopup="menu"
          aria-expanded={isListOpen}
        >
          <ChevronDown size={12} />
        </button>
        <DropdownPortal
          anchorRef={listButtonRef}
          isOpen={isListOpen}
          onClose={() => setIsListOpen(false)}
          className="py-1 min-w-[180px] max-h-[60vh] overflow-y-auto"
        >
          <div role="menu">
            {tabs.map((tab) => {
              const isOpen = activeTabId === tab.id || extraTabIds.includes(tab.id);
              return (
                <button
                  key={tab.id}
                  role="menuitem"
                  onClick={(e) => {
                    setIsListOpen(false);
                    handleTabClick(e, tab.id);
                  }}
                  className={`w-full flex items-center gap-2 px-3 py-1.5 text-xs text-left hover:bg-bg-tertiary ${
                    activeTabId === tab.id ? 'text-text-primary font-medium' : 'text-text-secondary'
                  }`}
                >
                  <span className="w-3 shrink-0">{isOpen && <Check size={12} />}</span>
                  <span className="truncate max-w-[240px]" title={tab.name}>{tab.name}</span>
                </button>
              );
            })}
          </div>
        </DropdownPortal>

        <div className="w-px h-4 bg-border-default shrink-0" />

        {overflow.left && (
          <button
            onClick={() => scrollTabs(-1)}
            className="flex items-center justify-center w-5 h-6 rounded shrink-0 text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary"
            title={t('dossier.tabs.scrollLeft')}
            aria-label={t('dossier.tabs.scrollLeft')}
          >
            <ChevronLeft size={14} />
          </button>
        )}

        {/* Named tabs: min-w-0 lets the strip shrink and scroll instead of
            pushing the tabs (and the + button) past the edge */}
        <div ref={scrollRef} onWheel={handleWheel} className="min-w-0 overflow-x-auto scrollbar-none">
          <div className="flex items-center gap-0.5 w-max">
          {tabs.map((tab) => (
            <TabButton
              key={tab.id}
              tabId={tab.id}
              label={tab.name}
              isActive={activeTabId === tab.id}
              isCombined={extraTabIds.includes(tab.id)}
              onClick={(e) => handleTabClick(e, tab.id)}
              onDoubleClick={() => handleDoubleClick(tab.id, tab.name)}
              onContextMenu={(e) => handleContextMenu(e, tab.id)}
              isEditing={editingTabId === tab.id}
              editValue={editValue}
              onEditChange={setEditValue}
              onEditCommit={commitRename}
              editInputRef={editingTabId === tab.id ? editInputRef : undefined}
              onClose={tabs.length > 1 ? () => {
                setPendingDeleteTabId(tab.id);
              } : undefined}
              draggable={tabs.length > 1 && editingTabId === null}
              isDragged={draggedTabId === tab.id}
              isDropTarget={dropTargetId === tab.id && draggedTabId !== tab.id}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', tab.id);
                setDraggedTabId(tab.id);
              }}
              onDragOver={(e) => {
                if (!draggedTabId) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (dropTargetId !== tab.id) setDropTargetId(tab.id);
              }}
              onDrop={(e) => {
                e.preventDefault();
                handleDrop(tab.id);
              }}
              onDragEnd={() => {
                setDraggedTabId(null);
                setDropTargetId(null);
              }}
            />
          ))}
          </div>
        </div>

        {overflow.right && (
          <button
            onClick={() => scrollTabs(1)}
            className="flex items-center justify-center w-5 h-6 rounded shrink-0 text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary"
            title={t('dossier.tabs.scrollRight')}
            aria-label={t('dossier.tabs.scrollRight')}
          >
            <ChevronRight size={14} />
          </button>
        )}

        <button
          onClick={handleCreate}
          className="flex items-center justify-center w-6 h-6 rounded text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary transition-colors shrink-0"
          title={t('dossier.tabs.new')}
        >
          <Plus size={14} />
        </button>
        {lakeEnd}
      </div>

      {/* Context menu */}
      {contextMenu && (
        <TabContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          combineLabel={
            activeTabId === null || contextMenu.tabId === activeTabId && extraTabIds.length === 0
              ? null
              : extraTabIds.includes(contextMenu.tabId) || contextMenu.tabId === activeTabId
                ? t('dossier.tabs.uncombine')
                : t('dossier.tabs.combine')
          }
          onCombine={() => {
            toggleCombinedTab(contextMenu.tabId);
            setContextMenu(null);
          }}
          onRename={handleRenameFromContext}
          onDelete={tabs.length > 1 ? handleDeleteFromContext : undefined}
          onClose={() => setContextMenu(null)}
          t={t}
        />
      )}

      {/* Delete confirmation modal */}
      {pendingDeleteTabId && (() => {
        const pendingTab = tabs.find((t) => t.id === pendingDeleteTabId);
        return (
          <ConfirmDeleteModal
            isOpen={true}
            onClose={() => setPendingDeleteTabId(null)}
            onConfirm={() => confirmDeleteTab(pendingDeleteTabId)}
            title={t('dossier.tabs.delete')}
            message={t('dossier.tabs.deleteConfirm', { name: pendingTab?.name ?? '' })}
          />
        );
      })()}
    </>
  );
}

// ── Tab Button ─────────────────────────────────────────

interface TabButtonProps {
  tabId: string;
  label: string;
  isActive: boolean;
  /** Shown together with the open tab (Ctrl+click) */
  isCombined?: boolean;
  onClick: (e: React.MouseEvent) => void;
  onDoubleClick?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  isEditing?: boolean;
  editValue?: string;
  onEditChange?: (v: string) => void;
  onEditCommit?: () => void;
  editInputRef?: React.RefObject<HTMLInputElement | null>;
  onClose?: () => void;
  draggable?: boolean;
  isDragged?: boolean;
  isDropTarget?: boolean;
  onDragStart?: (e: React.DragEvent) => void;
  onDragOver?: (e: React.DragEvent) => void;
  onDrop?: (e: React.DragEvent) => void;
  onDragEnd?: () => void;
}

function TabButton({
  tabId,
  label,
  isActive,
  isCombined,
  onClick,
  onDoubleClick,
  onContextMenu,
  isEditing,
  editValue,
  onEditChange,
  onEditCommit,
  editInputRef,
  onClose,
  draggable,
  isDragged,
  isDropTarget,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: TabButtonProps) {
  // Focus input when entering edit mode
  useEffect(() => {
    if (isEditing && editInputRef?.current) {
      editInputRef.current.focus();
      editInputRef.current.select();
    }
  }, [isEditing, editInputRef]);

  return (
    <div
      data-tab-id={tabId}
      className={`group flex items-center gap-1 px-2 h-6 text-xs rounded cursor-pointer select-none shrink-0 transition-colors ${
        isActive
          ? 'bg-bg-secondary text-text-primary font-medium border border-border-default'
          : isCombined
            ? 'bg-bg-secondary text-text-primary border border-border-default'
            : 'text-text-secondary hover:text-text-primary hover:bg-bg-tertiary'
      } ${isDragged ? 'opacity-50' : ''} ${isDropTarget ? 'outline outline-1 outline-accent' : ''}`}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
    >
      {isEditing ? (
        <input
          ref={editInputRef}
          value={editValue}
          onChange={(e) => onEditChange?.(e.target.value)}
          onBlur={onEditCommit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onEditCommit?.();
            if (e.key === 'Escape') onEditCommit?.();
          }}
          className="w-24 px-0.5 text-xs bg-transparent border-b border-accent outline-none text-text-primary"
          onClick={(e) => e.stopPropagation()}
        />
      ) : (
        <>
          <span className="truncate max-w-[120px]" title={label}>{label}</span>
        </>
      )}
      {/* Close button (visible on hover or when active, only if closable) */}
      {onClose && !isEditing && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          className={`flex items-center justify-center w-3.5 h-3.5 rounded-sm transition-opacity ${
            isActive
              ? 'text-text-tertiary hover:text-text-primary opacity-100'
              : 'opacity-0 group-hover:opacity-100 text-text-tertiary hover:text-text-primary'
          }`}
        >
          <X size={10} />
        </button>
      )}
    </div>
  );
}

// ── Context Menu ───────────────────────────────────────

interface TabContextMenuProps {
  x: number;
  y: number;
  /** "Combine" / "Uncombine" with the open tab; null when not offered */
  combineLabel: string | null;
  onCombine: () => void;
  onRename: () => void;
  onDelete?: () => void;
  onClose: () => void;
  t: (key: string) => string;
}

function TabContextMenu({ x, y, combineLabel, onCombine, onRename, onDelete, onClose, t }: TabContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [onClose]);

  return (
    <div
      ref={menuRef}
      className="fixed z-50 min-w-[140px] py-1 bg-bg-primary border border-border-default rounded shadow-md"
      style={{ left: x, top: y }}
    >
      {combineLabel && (
        <button
          onClick={onCombine}
          className="w-full px-3 py-1.5 text-xs text-left text-text-primary hover:bg-bg-tertiary"
        >
          {combineLabel}
        </button>
      )}
      <button
        onClick={onRename}
        className="w-full px-3 py-1.5 text-xs text-left text-text-primary hover:bg-bg-tertiary"
      >
        {t('dossier.tabs.rename')}
      </button>
      {onDelete && (
        <button
          onClick={onDelete}
          className="w-full px-3 py-1.5 text-xs text-left text-error hover:bg-bg-tertiary"
        >
          {t('dossier.tabs.delete')}
        </button>
      )}
    </div>
  );
}

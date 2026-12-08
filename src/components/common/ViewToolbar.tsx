import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Undo2, Redo2, Image, ImageOff, Eye, EyeOff, MessageCircle, MessageCircleOff } from 'lucide-react';
import { useUIStore, useHistoryStore } from '../../stores';
import { ActivityBar } from './ActivityBar';
import { useShallow } from 'zustand/react/shallow';

interface ViewToolbarProps {
  /** Left side content (e.g., element count) */
  leftContent?: ReactNode;
  /** Center content (e.g., zoom presets) */
  centerContent?: ReactNode;
  /** Right side content before common controls (e.g., view-specific buttons) */
  rightContent?: ReactNode;
  /** Show font mode toggle (for views with text labels) */
  /** Show hide-media toggle (default true, hide for views without media) */
  showMediaToggle?: boolean;
  /** Show comment badges toggle (default true, hide for views without badges) */
  showCommentBadgesToggle?: boolean;
}

export function ViewToolbar({
  leftContent,
  centerContent,
  rightContent,
  showMediaToggle = true,
  showCommentBadgesToggle = true,
}: ViewToolbarProps) {
  const { t } = useTranslation('pages');
  const { hideMedia, toggleHideMedia, anonymousMode, toggleAnonymousMode, showCommentBadges, toggleShowCommentBadges } = useUIStore(useShallow((s) => ({ hideMedia: s.hideMedia, toggleHideMedia: s.toggleHideMedia, anonymousMode: s.anonymousMode, toggleAnonymousMode: s.toggleAnonymousMode, showCommentBadges: s.showCommentBadges, toggleShowCommentBadges: s.toggleShowCommentBadges })));
  const { undo, redo } = useHistoryStore(useShallow((s) => ({ undo: s.undo, redo: s.redo })));
  const canUndoNow = useHistoryStore((s) => s.past.length > 0);
  const canRedoNow = useHistoryStore((s) => s.future.length > 0);

  return (
    <div className="relative min-h-10 flex items-center flex-nowrap px-3 py-1 border-b border-border-default bg-bg-primary shrink-0 gap-x-2 gap-y-1">
      <ActivityBar />
      {/* Left side: takes the room the right side leaves. What it may show without widening itself
          (the canvas selection's count) never moves the right side, nor the view under the toolbar */}
      <div className="flex items-center flex-wrap gap-x-2 gap-y-1 grow shrink-0 max-w-full self-start min-h-8">
        {leftContent}
      </div>

      {/* Center */}
      {centerContent && (
        <div className="flex items-center flex-wrap gap-x-2 gap-y-1 shrink-0">
          {centerContent}
        </div>
      )}

      {/* Right side - view-specific + common controls. Takes its full width on the
          first line; wraps its own buttons, rather than dropping as a whole block
          onto a second line, only when the window is too narrow for them */}
      <div className="flex items-center flex-wrap gap-x-1 gap-y-1 justify-end ml-auto flex-[0_1_auto] min-w-0 self-start min-h-8">
        {rightContent}

        {/* Separator if there's right content */}
        {rightContent && <div className="w-px h-4 bg-border-default mx-1 shrink-0" />}

        {/* Undo/Redo */}
        <button
          onClick={undo}
          disabled={!canUndoNow}
          className={`p-1.5 rounded transition-colors ${canUndoNow ? 'hover:bg-bg-tertiary text-text-secondary' : 'opacity-40 cursor-not-allowed text-text-tertiary'}`}
          title={t('dossier.viewToolbar.undo')}
        >
          <Undo2 size={16} />
        </button>
        <button
          onClick={redo}
          disabled={!canRedoNow}
          className={`p-1.5 rounded transition-colors ${canRedoNow ? 'hover:bg-bg-tertiary text-text-secondary' : 'opacity-40 cursor-not-allowed text-text-tertiary'}`}
          title={t('dossier.viewToolbar.redo')}
        >
          <Redo2 size={16} />
        </button>

        <div className="w-px h-4 bg-border-default mx-1" />

        {/* Hide media toggle */}
        {showMediaToggle && (
          <button
            onClick={toggleHideMedia}
            aria-pressed={hideMedia}
            className={`p-1.5 rounded transition-colors ${hideMedia ? 'bg-accent-light text-accent' : 'hover:bg-bg-tertiary text-text-secondary'}`}
            title={hideMedia ? t('dossier.viewToolbar.showMedia') : t('dossier.viewToolbar.blurMedia')}
          >
            {hideMedia ? <ImageOff size={16} /> : <Image size={16} />}
          </button>
        )}

        {/* Anonymous mode toggle */}
        <button
          onClick={toggleAnonymousMode}
          aria-pressed={anonymousMode}
          className={`p-1.5 rounded transition-colors ${anonymousMode ? 'bg-accent-light text-accent' : 'hover:bg-bg-tertiary text-text-secondary'}`}
          title={anonymousMode ? t('dossier.viewToolbar.showNames') : t('dossier.viewToolbar.anonymousMode')}
        >
          {anonymousMode ? <EyeOff size={16} /> : <Eye size={16} />}
        </button>

        {/* Comment badges toggle */}
        {showCommentBadgesToggle && (
          <button
            onClick={toggleShowCommentBadges}
            aria-pressed={showCommentBadges}
            className={`p-1.5 rounded transition-colors ${showCommentBadges ? 'bg-accent-light text-accent' : 'hover:bg-bg-tertiary text-text-secondary'}`}
            title={showCommentBadges ? t('dossier.viewToolbar.hideCommentBadges') : t('dossier.viewToolbar.showCommentBadges')}
          >
            {showCommentBadges ? <MessageCircle size={16} /> : <MessageCircleOff size={16} />}
          </button>
        )}

      </div>
    </div>
  );
}

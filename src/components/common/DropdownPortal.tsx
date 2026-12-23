import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface DropdownPortalProps {
  anchorRef: React.RefObject<HTMLElement | null>;
  isOpen: boolean;
  children: ReactNode;
  className?: string;
  onClose?: () => void;
}

export function DropdownPortal({
  anchorRef,
  isOpen,
  children,
  className = '',
  onClose
}: DropdownPortalProps) {
  const [position, setPosition] = useState({ top: 0, left: 0, width: 0 });
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen || !anchorRef.current) return;

    const MARGIN = 8;

    const updatePosition = () => {
      const rect = anchorRef.current?.getBoundingClientRect();
      if (!rect) return;

      // Clamp within the viewport so the dropdown is never cut off by the
      // window edge (e.g. pickers anchored in the right side panel)
      const dropdown = dropdownRef.current;
      const ddWidth = dropdown?.offsetWidth ?? 0;
      const ddHeight = dropdown?.offsetHeight ?? 0;

      let left = rect.left;
      if (ddWidth > 0) {
        left = Math.max(MARGIN, Math.min(left, window.innerWidth - ddWidth - MARGIN));
      }

      let top = rect.bottom + 4;
      if (ddHeight > 0 && top + ddHeight > window.innerHeight - MARGIN) {
        // Open upward when there is more room above the anchor
        const topAbove = rect.top - 4 - ddHeight;
        if (topAbove >= MARGIN) {
          top = topAbove;
        } else {
          top = Math.max(MARGIN, window.innerHeight - ddHeight - MARGIN);
        }
      }

      setPosition({ top, left, width: rect.width });
    };

    updatePosition();
    // Second pass once the dropdown has been laid out (real size known)
    const rafId = requestAnimationFrame(updatePosition);

    window.addEventListener('scroll', updatePosition, true);
    window.addEventListener('resize', updatePosition);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('resize', updatePosition);
    };
  }, [isOpen, anchorRef]);

  // Handle click outside
  useEffect(() => {
    if (!isOpen || !onClose) return;

    const handleClickOutside = (e: PointerEvent) => {
      const target = e.target as Node;

      if (dropdownRef.current?.contains(target)) {
        return;
      }

      if (anchorRef.current?.contains(target)) {
        return;
      }

      onClose();
    };

    // Use setTimeout to avoid immediate close on the same click that opened it.
    // A pointer press, caught on its way down: a view that stops it (the
    // canvas, the DataLake's views) or cancels its mouse events still closes
    // the dropdown when pressed.
    const timeoutId = setTimeout(() => {
      document.addEventListener('pointerdown', handleClickOutside, true);
    }, 0);

    return () => {
      clearTimeout(timeoutId);
      document.removeEventListener('pointerdown', handleClickOutside, true);
    };
  }, [isOpen, onClose, anchorRef]);

  // Escape closes. Listened on document, after the dropdown's own fields
  // (a field that handles Escape calls preventDefault), and stopped there so
  // the page shortcuts on window (Escape deselects on the canvas) do not act.
  useEffect(() => {
    if (!isOpen || !onClose) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.stopPropagation();
      onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return createPortal(
    <div
      ref={dropdownRef}
      className={`fixed bg-bg-primary border border-border-default rounded shadow-lg z-[9999] ${className}`}
      style={{
        top: position.top,
        left: position.left,
        minWidth: position.width,
      }}
    >
      {children}
    </div>,
    document.body
  );
}

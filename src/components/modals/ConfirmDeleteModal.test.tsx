// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ConfirmDeleteModal } from './ConfirmDeleteModal';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('ConfirmDeleteModal', () => {
  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = '';
  });

  async function confirm(onConfirm: () => Promise<void>) {
    const onClose = vi.fn();
    const el = document.createElement('div');
    document.body.appendChild(el);
    root = createRoot(el);
    act(() => root!.render(<ConfirmDeleteModal isOpen onClose={onClose} onConfirm={onConfirm} title="T" message="M" />));
    const button = document.querySelector<HTMLButtonElement>('[data-testid="confirm-delete"]');
    expect(button).not.toBeNull();
    await act(async () => {
      button!.click();
    });
    return { onClose, button: button! };
  }

  it('closes once the deletion is done', async () => {
    const { onClose } = await confirm(() => Promise.resolve());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('stays open, and usable again, when the deletion fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { onClose, button } = await confirm(() => Promise.reject(new Error('busy')));
    expect(onClose).not.toHaveBeenCalled();
    expect(button.disabled).toBe(false);
    warn.mockRestore();
  });
});

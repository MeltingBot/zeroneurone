import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Ban, Check, FilePlus, Paperclip } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useDossierStore, toast } from '../../stores';
import type { Asset } from '../../types';
import { attachmentFile, attachmentMimeType, type EmlAttachment } from '../../services/emlParser';
import { isAllowedAttachment } from '../../utils/attachmentTypes';
import { formatBytes } from '../../utils/formatBytes';
import { attachFile, type AssetOwner } from '../panels/assetActions';

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The files of a mail, under its preview: each one can join the element (or
 * link) that holds the mail, as a file dropped there would.
 */
export function EmlAttachments({ mail, attachments }: { mail: Asset; attachments: readonly EmlAttachment[] }) {
  const { t, i18n } = useTranslation('panels');
  const { elements, links, assets } = useDossierStore(useShallow((s) => ({ elements: s.elements, links: s.links, assets: s.assets })));
  const owners = useMemo<AssetOwner[]>(() => [
    ...elements.filter((el) => el.assetIds?.includes(mail.id)).map((el) => ({ kind: 'element' as const, id: el.id })),
    ...links.filter((l) => l.assetIds?.includes(mail.id)).map((l) => ({ kind: 'link' as const, id: l.id })),
  ], [elements, links, mail.id]);
  // Contents already held by every owner of the mail
  const held = useMemo(() => {
    const byId = new Map(assets.map((a) => [a.id, a.hash]));
    const sets = owners.map((o) => {
      const item = o.kind === 'element' ? elements.find((el) => el.id === o.id) : links.find((l) => l.id === o.id);
      return new Set((item?.assetIds ?? []).map((id) => byId.get(id)).filter(Boolean));
    });
    return (hash: string | undefined) => !!hash && sets.length > 0 && sets.every((set) => set.has(hash));
  }, [assets, owners, elements, links]);

  const [hashes, setHashes] = useState<(string | null)[]>([]);
  const [busy, setBusy] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    void Promise.all(attachments.map((a) => {
      try {
        return sha256(a.bytes()).catch(() => null);
      } catch {
        return Promise.resolve(null);
      }
    })).then((list) => { if (live) setHashes(list); });
    return () => { live = false; };
  }, [attachments]);

  const add = async (index: number) => {
    setBusy(index);
    try {
      const file = attachmentFile(attachments[index]);
      for (const owner of owners) await attachFile(owner, file);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-border-default text-xs" data-testid="eml-attachments">
      <Paperclip size={14} className="text-text-tertiary flex-shrink-0" aria-label={t('detail.files.emlAttachments')} />
      {attachments.map((a, i) => {
        const allowed = isAllowedAttachment(a.filename, attachmentMimeType(a.filename, a.mimeType));
        const inOwner = held(hashes[i] ?? undefined);
        return (
          <span key={`${i}-${a.filename}`} className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border-default bg-bg-secondary max-w-full">
            <span className="truncate text-text-primary" title={a.filename}>{a.filename}</span>
            {a.size !== null && <span className="text-text-tertiary flex-shrink-0">{formatBytes(a.size, i18n.language)}</span>}
            {owners.length === 0 ? null : !allowed ? (
              <Ban size={13} className="text-text-tertiary flex-shrink-0" aria-label={t('detail.files.emlNotAccepted')}>
                <title>{t('detail.files.emlNotAccepted')}</title>
              </Ban>
            ) : inOwner ? (
              <Check size={13} className="text-success flex-shrink-0" aria-label={t('detail.files.emlInElement')}>
                <title>{t('detail.files.emlInElement')}</title>
              </Check>
            ) : (
              <button
                type="button"
                onClick={() => void add(i)}
                disabled={busy !== null}
                data-testid="eml-attachment-add"
                className="p-0.5 text-text-tertiary hover:text-accent disabled:opacity-40 flex-shrink-0"
                title={t('detail.files.emlAddToElement')}
                aria-label={t('detail.files.emlAddToElement')}
              >
                <FilePlus size={13} className={busy === i ? 'animate-pulse' : ''} />
              </button>
            )}
          </span>
        );
      })}
    </div>
  );
}

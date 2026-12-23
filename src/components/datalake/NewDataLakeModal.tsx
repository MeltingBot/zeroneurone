import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FileUp } from 'lucide-react';
import { Modal, IconButton, Input } from '../common';
import { REFERENTIAL_NAME_MAX } from '../../db/importedData';
import type { DataLakeActionsApi } from '../../hooks/useDataLakeActions';

/** A new DataLake: its name, then the file it is made from (the mapping follows, shown by `<DataLakeActions>`). */
export function NewDataLakeModal({ isOpen, onClose, actions }: { isOpen: boolean; onClose: () => void; actions: DataLakeActionsApi }) {
  const { t } = useTranslation('modals');
  const [name, setName] = useState('');
  const close = () => {
    setName('');
    onClose();
  };
  return (
    <Modal isOpen={isOpen} onClose={close} title={t('referentials.newTitle')} width="sm">
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) actions.pickFile({ name: name.trim() }, undefined, close);
        }}
      >
        <div className="flex-1">
          <Input label={t('referentials.newName')} value={name} maxLength={REFERENTIAL_NAME_MAX} onChange={(e) => setName(e.target.value)} data-testid="referential-name" />
        </div>
        <IconButton type="submit" disabled={!name.trim()} title={t('referentials.chooseFileTitle')} data-testid="referential-file">
          <FileUp size={16} />
        </IconButton>
      </form>
    </Modal>
  );
}

// The encryption state a referential shows: its record when it says, else the current key.
import 'fake-indexeddb/auto';
import { describe, it, expect, afterEach } from 'vitest';
import { referentialEncrypted } from './storageSelect';
import { useEncryptionStore } from '../stores/encryptionStore';

const KEY = new Uint8Array(32).fill(3);
const initial = useEncryptionStore.getState();

afterEach(() => useEncryptionStore.setState({ isReady: initial.isReady, isEnabled: initial.isEnabled, dek: initial.dek }));

describe('referentialEncrypted', () => {
  it('follows the record when it holds a state, whatever the key', async () => {
    useEncryptionStore.setState({ isReady: true, isEnabled: true, dek: KEY });
    expect(await referentialEncrypted(false)).toBe(false);
    useEncryptionStore.setState({ isReady: true, isEnabled: false, dek: null });
    expect(await referentialEncrypted(true)).toBe(true);
  });

  it('falls back on the current key when the record says nothing', async () => {
    useEncryptionStore.setState({ isReady: true, isEnabled: true, dek: KEY });
    expect(await referentialEncrypted(undefined)).toBe(true);
    useEncryptionStore.setState({ isReady: true, isEnabled: false, dek: null });
    expect(await referentialEncrypted(undefined)).toBe(false);
  });
});

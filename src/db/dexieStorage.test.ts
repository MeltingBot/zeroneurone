import 'fake-indexeddb/auto';
import { createDexieStorage } from './dexieStorage';
import { storageContract } from './storage.contract';

storageContract('Dexie', async () => createDexieStorage());

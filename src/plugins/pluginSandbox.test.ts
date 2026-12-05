// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, it, expect, vi } from 'vitest';
import { createScopedPluginAPI } from './pluginAPI';
import { buildSandboxedAPI } from './pluginSandbox';

describe('buildSandboxedAPI repositories', () => {
  it('gives a plugin with repositories:read the reads of the dossier repository, not its writes', async () => {
    const scoped = createScopedPluginAPI('p');
    const deleteSpy = vi.spyOn(scoped.repositories.dossierRepository, 'delete').mockResolvedValue();
    const repos = buildSandboxedAPI(scoped, 'community', ['repositories:read']).repositories;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(repos.dossierRepository.getById).toBe(scoped.repositories.dossierRepository.getById);
    expect(repos.dossierRepository.getAllTags).toBe(scoped.repositories.dossierRepository.getAllTags);
    expect(repos.investigationRepository).toBe(repos.dossierRepository);

    await repos.dossierRepository.delete('d1' as never);
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('"delete" blocked'));
    errors.mockRestore();
  });

  it('leaves the writes to repositories:write', () => {
    const scoped = createScopedPluginAPI('p');
    const repos = buildSandboxedAPI(scoped, 'community', ['repositories:write']).repositories;
    expect(repos.dossierRepository.delete).toBe(scoped.repositories.dossierRepository.delete);
  });
});

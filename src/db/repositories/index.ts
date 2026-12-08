export { dossierRepository } from './dossierRepository';
export { dossierRepository as investigationRepository } from './dossierRepository'; // legacy alias for OneNeurone
// Plugins in workspace mode import these by this path: they keep the signatures
// plugins know (an id without its dossier: the open one). ZN's own code imports
// the repositories that name the dossier from './elementRepository' and './linkRepository'.
export { pluginElementRepository as elementRepository, pluginLinkRepository as linkRepository } from '../../plugins/legacyRepositories';
export { tagSetRepository } from './tagSetRepository';
export { customIconRepository } from './customIconRepository';
export { reportRepository } from './reportRepository';
export { tabRepository } from './tabRepository';
export { queryRepository } from './queryRepository';

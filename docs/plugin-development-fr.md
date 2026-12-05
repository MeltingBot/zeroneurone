# Guide de developpement de plugins ZeroNeurone

Ce guide explique comment etendre ZeroNeurone avec des plugins. Le systeme de plugins est base sur des slots : vous enregistrez des extensions dans des slots nommes, et les composants ZN les consomment automatiquement.

## Principes

1. **Le registre est vide par defaut** — ZN fonctionne identiquement avec 0 plugins
2. **Aucun code conditionnel** — Les composants ZN iterent sur les slots ; vide = rien rendu
3. **Pas de nouvelle dependance** — Les plugins utilisent React, Zustand, Dexie et JSZip deja presents dans ZN
4. **Zero impact performance si vide** — Des tableaux vides iteres, rien de plus
5. **API stable** — Un breaking change sur un slot = bump majeur ZN

## Demarrage rapide

### 1. Creer votre fichier plugin

```typescript
// src/plugins/myPlugin.ts (ou un package npm separe)
import { registerPlugin } from '../plugins/pluginRegistry';

export function initMyPlugin() {
  // Ajouter une entree de menu contextuel sur les elements
  registerPlugin('contextMenu:element', {
    id: 'my-plugin-action',
    label: 'Analyser avec MyPlugin',
    icon: 'Brain',              // N'importe quel nom d'icone Lucide
    separator: true,            // Ignore : separateurs geres par ZN
    action: (context) => {
      console.log('Elements selectionnes:', context.elementIds);
      // Votre logique ici
    },
    visible: (context) => context.elementIds.length > 0,
  });
}
```

### 2. Enregistrer avant le montage de l'app

Dans `src/main.tsx`, appelez votre fonction d'init **avant** le rendu React :

```typescript
import { initMyPlugin } from './plugins/myPlugin';

// 1. Enregistrer les plugins
initMyPlugin();

// 2. Monter React (code existant)
ReactDOM.createRoot(document.getElementById('root')!).render(<App />);
```

### 3. Tester dans la console du navigateur

Vous pouvez aussi enregistrer des plugins a l'execution pour tester rapidement :

```javascript
// Ouvrir la console DevTools
import('/src/plugins/pluginRegistry').then(({ registerPlugin }) => {
  registerPlugin('contextMenu:element', {
    id: 'test',
    label: 'Plugin Test',
    icon: 'Star',
    separator: true,
    action: () => alert('Le plugin fonctionne !'),
  });
});
```

Clic droit sur un element pour voir la nouvelle entree de menu.

## Slots disponibles

### `header:right` — Composants du header

Injectez des composants React dans la barre d'outils du header (cote droit, avant le lien Ko-fi).

```typescript
import { registerPlugin } from '../plugins/pluginRegistry';

function MyHeaderButton() {
  return (
    <button
      onClick={() => console.log('clic')}
      className="p-1 text-text-secondary hover:text-text-primary"
      title="Mon Plugin"
    >
      <span className="text-xs">MP</span>
    </button>
  );
}

registerPlugin('header:right', MyHeaderButton);
```

**Props recues :** aucune

### `home:actions` — Actions de la page d'accueil

Injectez des composants React dans la page d'accueil — a la fois dans le footer de la landing (avant le bouton theme) et dans la toolbar de la vue liste. Les composants recoivent une prop `context` pour savoir sur quelle page ils se trouvent.

```typescript
import { registerPlugin } from '../plugins/pluginRegistry';
import type { HomeActionsProps } from '../types/plugins';

function MyHomeAction({ context }: HomeActionsProps) {
  return (
    <button
      onClick={() => console.log('clic depuis', context)}
      className="inline-flex items-center gap-1.5 text-xs text-text-tertiary hover:text-text-secondary transition-colors"
    >
      {context === 'landing' ? 'Demarrer' : 'Mon Action'}
    </button>
  );
}

registerPlugin('home:actions', MyHomeAction);
```

**Props recues :** `{ context: 'landing' | 'dossiers' }`

### `home:banner` — Banniere pleine largeur

Injectez des composants React en haut de la page d'accueil, au-dessus du hero (landing) ou de la liste d'dossiers. Le composant occupe toute la largeur disponible — ideal pour des annonces, alertes ou branding personnalise.

```typescript
import { registerPlugin } from '../plugins/pluginRegistry';

function MyBanner() {
  return (
    <div className="bg-bg-secondary border-b border-border-default px-6 py-3 text-center text-sm text-text-secondary">
      Instance interne — Ne pas diffuser
    </div>
  );
}

registerPlugin('home:banner', MyBanner);
```

**Props recues :** aucune

**Emplacement :** Rendu au-dessus du contenu principal dans les deux vues de la page d'accueil (landing et liste). Le composant est en dehors du conteneur `max-w-4xl`, il occupe donc toute la largeur.

### `home:card` — Carte d'extension structuree

Enregistrez votre plugin comme une carte dans la section "Extensions" de la page d'accueil. ZN controle le rendu — vous declarez des metadonnees, pas du JSX.

```typescript
import { registerPlugin } from '../plugins/pluginRegistry';

registerPlugin('home:card', {
  id: 'my-plugin',
  name: 'Mon Plugin',
  description: 'Description courte de ce que fait le plugin.',
  icon: 'Brain',                    // Nom d'icone Lucide
  version: '1.0.0',                 // Optionnel
  license: 'MIT',                   // Optionnel
  docUrl: 'https://example.com',    // Optionnel — lien Documentation
  features: ['Analyse', 'Export'],  // Optionnel — badges de fonctionnalites
  onConfigure: () => {              // Optionnel — bouton reglages
    console.log('Ouvrir les parametres');
  },
});
```

**Interface :**

```typescript
interface HomeCardRegistration {
  id: string;
  name: string;
  description: string;
  icon: string;
  version?: string;
  license?: string;
  docUrl?: string;
  features?: string[];
  onConfigure?: () => void;
  actions?: CardAction[];
}

interface CardAction {
  label: string;
  icon: string;       // Nom d'icone Lucide
  onClick: () => void;
}
```

**Emplacement :** Section "Extensions" sur la landing page, entre la grille de fonctionnalites et le footer. Affichee uniquement si au moins une carte est enregistree. Le rendu est gere par ZN — style coherent avec les tuiles existantes.

#### Actions des cartes

Les cartes peuvent declarer un tableau `actions` en complement de `onConfigure`. Chaque action s'affiche comme un petit bouton dans le footer de la carte.

```typescript
registerPlugin('home:card', {
  id: 'my-plugin',
  name: 'Mon Plugin',
  description: 'Description courte de ce que fait le plugin.',
  icon: 'Brain',
  onConfigure: () => { /* reglages */ },
  actions: [
    { label: 'Analyse croisee', icon: 'GitCompare', onClick: () => { /* ... */ } },
    { label: 'Exporter les donnees', icon: 'Download', onClick: () => { /* ... */ } },
  ],
});
```

### `app:global` — Composants globaux

Injectez des composants React a la racine de l'App. Ils sont toujours montes, independamment de la page courante — ideal pour les modales globales, overlays ou services d'arriere-plan qui doivent rester actifs a travers la navigation.

```typescript
import { registerPlugin } from '../plugins/pluginRegistry';

function GlobalOverlay() {
  // Toujours monte, utiliser createPortal pour les modales
  return null; // ou votre composant overlay
}

registerPlugin('app:global', GlobalOverlay, 'my-plugin');
```

**Props recues :** aucune

Contrairement a `header:right` ou `home:banner`, les composants dans `app:global` ne sont pas lies a une page specifique. Ils restent montes que l'utilisateur soit sur la page d'accueil, dans une dossier ou ailleurs.

### `panel:right` — Onglets du panneau lateral

Ajoutez un onglet personnalise au panneau lateral droit (a cote de Detail, Insights, Filtres, Vues, Rapport).

```typescript
import { registerPlugin } from '../plugins/pluginRegistry';
import type { PanelPluginProps } from '../types/plugins';

function MyPanel({ dossierId }: PanelPluginProps) {
  return (
    <div className="p-4">
      <h3 className="text-sm font-semibold mb-2">Mon Plugin</h3>
      <p className="text-xs text-text-secondary">
        Dossier : {dossierId}
      </p>
    </div>
  );
}

registerPlugin('panel:right', {
  id: 'my-plugin-panel',
  label: 'Mon Plugin',
  icon: 'Brain',          // Nom d'icone Lucide
  component: MyPanel,
});
```

**Props recues :** `{ dossierId: string }`

Le panneau apparait comme un nouvel onglet dans le panneau lateral. L'icone est resolue dynamiquement depuis `lucide-react`.

### `contextMenu:element` / `contextMenu:link` / `contextMenu:canvas` — Menu contextuel

Ajoutez des entrees au menu contextuel (clic droit). Trois slots separes selon ce qui a ete clique.

```typescript
interface ContextMenuExtension {
  id: string;                                    // Identifiant unique
  label: string;                                 // Label affiche
  icon: string;                                  // Nom d'icone Lucide (PascalCase)
  separator?: boolean;                           // Ignore (compatibilite), separateurs geres par ZN
  action: (context: MenuContext) => void | Promise<void>;        // Handler de clic (sync ou async)
  visible?: (context: MenuContext) => boolean | Promise<boolean>; // Condition de visibilite
  children?: (context: MenuContext) => Promise<ContextMenuChild[]>; // Sous-menu dynamique
  pluginId?: string;                             // Auto-rempli par registerPlugin
}

interface ContextMenuChild {
  id: string;                                    // Identifiant unique du sous-item
  label: string;                                 // Label affiche
  icon?: string;                                 // Nom d'icone Lucide (optionnel)
  action: () => void | Promise<void>;           // Handler de clic
}

interface MenuContext {
  elementIds: string[];                          // IDs des elements selectionnes
  linkIds: string[];                             // IDs des liens selectionnes
  canvasPosition?: { x: number; y: number };     // Position du clic droit
  hasTextAssets: boolean;                        // A du texte extractible
  dossierId: string;                             // Dossier courant
}
```

Les trois slots sont actifs dans les trois menus contextuels :
- `contextMenu:element` — clic droit sur un element (ou une selection)
- `contextMenu:link` — clic droit sur un lien
- `contextMenu:canvas` — clic droit sur le canvas (vide ou avec selection)

**Exemple : action sur element visible uniquement en selection simple**

```typescript
registerPlugin('contextMenu:element', {
  id: 'enrich-osint',
  label: 'Enrichissement OSINT',
  icon: 'Search',
  separator: true,
  action: async (ctx) => {
    const elementId = ctx.elementIds[0];
    // Appel a votre API d'enrichissement...
  },
  visible: (ctx) => ctx.elementIds.length === 1,
});
```

**Exemple : action canvas (clic droit dans le vide)**

```typescript
registerPlugin('contextMenu:canvas', {
  id: 'generate-timeline',
  label: 'Generer rapport chronologique',
  icon: 'Clock',
  action: (ctx) => {
    console.log('Position canvas:', ctx.canvasPosition);
  },
});
```

**Exemple : sous-menu dynamique sur un lien**

```typescript
registerPlugin('contextMenu:link', {
  id: 'link-actions',
  label: 'Actions sur le lien',
  icon: 'Workflow',
  action: () => {},  // Parent ne fait rien, les enfants gerent
  children: async (ctx) => {
    const linkId = ctx.linkIds[0];
    return [
      { id: 'tag-link', label: 'Taguer le lien', action: () => tagLink(linkId) },
      { id: 'export-link', label: 'Exporter', icon: 'Download', action: () => exportLink(linkId) },
    ];
  },
});
```

#### Affichage dans le menu

ZN construit le menu à partir de vos entrées ; vous n'avez rien à gérer côté plugin.

- **`visible` asynchrone** : la promesse est attendue avant l'affichage (les entrées de tous les plugins sont résolues en parallèle, une fois à l'ouverture du menu). Une exception ou un rejet équivaut à `false`.
- **`children`** : pris en charge dans les trois menus.
  - 0 enfant → clic sur l'entrée = `action(context)`
  - 1 enfant → l'entrée affiche le label de l'enfant et exécute directement son `action()`
  - 2 enfants ou plus → sous-menu
- **Regroupement par plugin** : un plugin qui a une seule entrée visible reste au premier niveau ; à partir de 2 entrées, elles sont regroupées dans un sous-menu portant le nom du plugin (le `name` de sa carte `home:card`, sinon son `pluginId`). Choisissez des labels qui se comprennent seuls (« Suggérer un tag » plutôt que « Suggérer »).
- **`separator`** : ignoré (conservé pour compatibilité) — les séparateurs sont gérés par ZN.
- Les entrées plugins apparaissent après les actions natives, juste avant « Supprimer ». Le menu est navigable au clavier (↑ ↓ → ← Entrée Échap).

**Quel slot choisir ?** Le menu contextuel sert aux actions liées à ce qui a été cliqué : un élément, un lien, ou une position sur le canvas (`canvasPosition`). Une action qui porte sur tout le dossier (sauvegarde, changement de réglage, ouverture d'un panneau) a sa place dans `header:right` ou `panel:right`, pas dans `contextMenu:canvas`.

### `keyboard:shortcuts` — Raccourcis clavier

Enregistrez des raccourcis clavier supplementaires. Les raccourcis natifs ZN sont toujours prioritaires.

```typescript
registerPlugin('keyboard:shortcuts', {
  keys: 'ctrl+shift+p',        // Format : modifieur+modifieur+touche
  action: () => {
    console.log('Raccourci plugin declenche');
  },
  description: 'Ouvrir Mon Plugin',
  scope: 'global',              // 'global' ou 'panel'
});
```

**Format des touches :** minuscules, separes par `+`. Modifieurs supportes : `ctrl`, `shift`, `alt`.

**Convention :** Utilisez `Ctrl+Shift+*` (combinaisons a 3 touches) pour eviter les conflits avec les raccourcis natifs ZN (2 touches).

### `report:toolbar` — Boutons de la toolbar rapport

Ajoutez des boutons dans la toolbar du panneau rapport (a cote des boutons d'export).

```typescript
import type { ReportToolbarPluginProps } from '../types/plugins';

function MyReportButton({ dossierId }: ReportToolbarPluginProps) {
  return (
    <button
      onClick={() => console.log('Generer resume IA pour', dossierId)}
      className="p-1 text-text-secondary hover:text-accent"
      title="Resume IA"
    >
      <Brain size={14} />
    </button>
  );
}

registerPlugin('report:toolbar', MyReportButton);
```

**Props recues :** `{ dossierId: string }`

### `report:sectionActions` — Actions par section de rapport

Ajoutez des boutons d'action par section de rapport (a cote du bouton supprimer).

```typescript
import type { ReportSectionPluginProps } from '../types/plugins';

function MySectionAction({ sectionId, dossierId }: ReportSectionPluginProps) {
  return (
    <button
      onClick={() => console.log('Traiter section', sectionId)}
      className="p-0.5 text-text-secondary hover:text-accent"
      title="Traiter avec IA"
    >
      <Sparkles size={14} />
    </button>
  );
}

registerPlugin('report:sectionActions', MySectionAction);
```

**Props recues :** `{ sectionId: string, dossierId: string }`

### `export:hooks` / `import:hooks` — Cycle de vie ZIP

Accrochez-vous au processus d'export/import ZIP pour sauvegarder/restaurer les donnees de votre plugin.

```typescript
registerPlugin('export:hooks', {
  name: 'my-plugin',
  onExport: async (zip, dossierId) => {
    // Lire vos donnees depuis Dexie
    const myData = await db.pluginData
      .where({ pluginId: 'my-plugin', dossierId })
      .toArray();

    // Ajouter au ZIP
    zip.file('plugins/my-plugin.json', JSON.stringify(myData));
  },
});

registerPlugin('import:hooks', {
  name: 'my-plugin',
  onImport: async (zip, dossierId) => {
    const file = zip.file('plugins/my-plugin.json');
    if (!file) return;

    const data = JSON.parse(await file.async('string'));
    // Restaurer vos donnees dans Dexie
    for (const row of data) {
      await db.pluginData.put({ ...row, dossierId });
    }
  },
});
```

**Gestion d'erreur :** Si votre hook lance une exception, ZN l'intercepte, logue un avertissement et continue. L'echec de votre plugin ne bloque jamais l'export/import.

### `source:scheme` — Liens de plugin dans les champs Source

Rend cliquables les liens `[libelle](schema:valeur)` d'un schema propre au plugin, dans les champs Source (element, lien, evenement). Sans plugin enregistre pour le schema, le lien reste du texte.

```typescript
registerPlugin('source:scheme', {
  scheme: 'mn',                                   // [PV p.3](mn:1a2b3c4d)
  resolve: (value, ctx) => annotationExists(ctx.dossierId, value), // false → libelle grise, non cliquable
  open: (value, ctx) => openReader(ctx.dossierId, value),
  // Optionnel : fichier du dossier (et page PDF) vise par le lien, pour les exports
  locate: (value, ctx) => ({ assetId: annotationAsset(ctx.dossierId, value), page: 3 }),
  pluginId: 'markneurone',
});
```

- `value` est le texte apres `schema:` (ici `1a2b3c4d`) ; `ctx` vaut `{ dossierId }`.
- `locate` (optionnel, synchrone) renvoie `{ assetId, page? }` ou `null`. L'export Obsidian en fait un lien vers la copie du fichier dans `attachments/`, a la page donnee pour un PDF (`#page=3`). Sans `locate`, ou s'il renvoie `null` ou leve une exception, le lien reste son libelle. Pris en compte si `api.features?.sourceSchemeLocate` est vrai (2.89+) ; ignore par les versions precedentes.
- `resolve` est appele a chaque affichage : il doit etre synchrone et rapide.
- Nom de schema : minuscules, `[a-z][a-z0-9+.-]*`. Les schemas `http`, `https`, `asset`, `javascript`, `vbscript`, `data`, `file`, `blob`, `about`, `mailto` et `tel` sont refuses. Si deux plugins declarent le meme schema, le premier enregistre l'emporte.
- Dans les sorties (matrice, timeline, rapports, export ANX), un lien de plugin est remplace par son libelle ; dans l'export Obsidian aussi, sauf s'il est localise par `locate`.
- Une exception dans `resolve` grise le lien ; une exception dans `open` est loguee, sans autre effet.
- Disponible si `api.features?.sourceSchemes` est vrai.

## Persistence des donnees

ZN fournit une table generique `pluginData` dans Dexie pour le stockage des plugins :

```typescript
interface PluginDataRow {
  pluginId: string;        // Identifiant de votre plugin
  dossierId: string; // Dossier associee
  key: string;             // Cle de donnee
  value: any;              // Vos donnees (toute valeur serialisable)
}
```

**Index compose :** `[pluginId+dossierId+key]` — requetes efficaces par plugin par dossier.

### Exemple d'utilisation

```typescript
import { db } from '../db/database';

// Ecriture
await db.pluginData.put({
  pluginId: 'my-plugin',
  dossierId: 'inv-123',
  key: 'settings',
  value: { threshold: 0.5, enabled: true },
});

// Lecture
const row = await db.pluginData.get({
  pluginId: 'my-plugin',
  dossierId: 'inv-123',
  key: 'settings',
});
console.log(row?.value); // { threshold: 0.5, enabled: true }

// Lire toutes les cles d'un plugin dans une dossier
const allRows = await db.pluginData
  .where({ pluginId: 'my-plugin', dossierId: 'inv-123' })
  .toArray();

// Suppression
await db.pluginData.delete(['my-plugin', 'inv-123', 'settings']);
```

### API scopee (plugins externes)

Les plugins externes charges via `manifest.json` recoivent une API **scopee** ou le `pluginId` est injecte automatiquement. Inutile de le passer :

```javascript
// Dans register(api) :
// api.pluginId est disponible (ex: "my-plugin")

// Ecriture (dossierId, key, value — pas de pluginId necessaire)
await api.pluginData.set(dossierId, 'settings', { threshold: 0.5 });

// Lecture
const settings = await api.pluginData.get(dossierId, 'settings');

// Suppression
await api.pluginData.remove(dossierId, 'settings');
```

Cela empeche un plugin de lire ou ecrire les donnees d'un autre plugin.

### Donnees globales (hors dossier)

Pour les donnees non liees a un dossier (credentials serveur, preferences, licence), utilisez les methodes globales :

```javascript
// Ecriture (key, value — pas de pluginId pour les plugins externes)
await api.pluginData.setGlobal('serverUrl', 'https://...');
await api.pluginData.setGlobal('apiKey', 'xxx');

// Lecture
const url = await api.pluginData.getGlobal('serverUrl');

// Suppression
await api.pluginData.removeGlobal('serverUrl');
```

**Note :** Les donnees globales ne sont PAS affectees par la suppression d'un dossier.

### Données partagées en collaboration (ZN 2.63+)

Par défaut, `pluginData` reste sur le poste. Dans un dossier partagé, les autres membres ne voient pas ces données. Un plugin peut déclarer des préfixes de clés **partagés** : `set` et `remove` sur ces clés passent alors aussi par le Y.Doc du dossier, avec le même chiffrement de bout en bout.

```javascript
if (api.features?.sharedPluginData) {
  // À l'enregistrement : clés partagées
  api.pluginData.shareKeys(['ann:']);

  // Changement fait par un autre membre (Dexie est déjà à jour)
  api.pluginData.onRemoteChange(({ dossierId, key, deleted }) => {
    invalidateCache(dossierId, key);
  });
}

// Toutes les clés d'un préfixe
const entries = await api.pluginData.list(dossierId, 'ann:<hash>:'); // [{ key, value }]
```

- Valeurs JSON uniquement : une `Date` revient sous forme de chaîne.
- Conflits : la dernière écriture gagne, clé par clé. Préférez une clé par objet (`ann:<hash>:<id>`) à un tableau sous une seule clé : sinon deux membres qui écrivent en même temps s'écrasent.
- Ne partagez ni secrets, ni réglages du poste, ni données volumineuses : tout ce qui est partagé est stocké dans le Y.Doc.
- Passez par `api.pluginData` : une écriture directe dans `db.pluginData` n'est pas partagée.

### Nettoyage automatique

Quand un dossier est supprime, ZN nettoie automatiquement les `pluginData` associees a ce dossier. Plus besoin de gerer ce cas cote plugin.

## Verrou d'ecriture (`api.writeLock`, ZN 2.84+)

Un plugin peut suspendre toutes les ecritures : tous les dossiers, ainsi que la creation et la suppression de dossiers et les imports. Cas typique : un plugin de journal dont le serveur ne repond plus. Un bandeau « Modifications suspendues : <raison> » s'affiche, et toute tentative d'ecriture est refusee avec ce message. Permission `writeLock` (les plugins `trusted` l'ont).

```javascript
api.writeLock.set('serveur de journal injoignable'); // suspendre
api.writeLock.clear();                               // lever le verrou de ce plugin
api.writeLock.current();                             // raison du verrou en cours, ou null
```

Chaque plugin ne leve que son propre verrou.

## Bus d'evenements (`api.events`)

Les plugins peuvent reagir aux changements de donnees via un bus d'evenements pub/sub. Les callbacks sont toujours encapsules dans un try/catch — un plugin defaillant ne plante jamais ZN.

```javascript
// S'abonner a un evenement — retourne une fonction unsubscribe
const unsub = api.events.on('element:created', (event) => {
  console.log('Nouvel element:', event.entityId, 'dans', event.dossierId);
});

// Tout recevoir, evenements des plugins compris (journal d'audit) — ZN 2.83+
const unsubAll = api.events.onAny((event) => journal.push(event));

// Emettre un evenement du plugin — toujours sous son prefixe `<pluginId>:` — ZN 2.83+
api.events.emit('mon-plugin:analyse', dossierId, { modele: 'x' });

unsub();
unsubAll();
```

Chaque poste emet les actions faites sur lui : une modification recue d'un collaborateur n'emet rien (elle a ete emise sur son poste). Ne sont volontairement pas emis : les deplacements d'elements, l'ordre des pieces jointes, les reglages d'affichage, la selection, les filtres.

### Evenements disponibles

| Evenement | entityId | Declenche quand | `meta` |
|-----------|----------|-----------------|--------|
| `dossier:created` | — | Nouveau dossier cree | |
| `dossier:updated` | — | Metadonnees dossier modifiees | `fields` ; `changes` (`{ champ: { from, to } }`) pour la retention et la cloture |
| `dossier:deleted` | — | Dossier supprime (emis AVANT la suppression) | |
| `dossier:purged` | — | Apres la suppression | `receipt` : chaque stockage verifie et ce qui y reste |
| `dossier:caseClosed` / `dossier:caseReopened` | — | Dossier cloture (lecture seule) / rouvert | |
| `dossier:opened` / `dossier:closed` | — | Dossier charge / decharge dans la fenetre | |
| `dossier:imported` | — | Import termine | `format`, `into` (dossier existant), `elements`, `links`, `assets`, `via` |
| `dossier:exported` | — | Quelque chose sort de l'application | `format` : zip, json, csv, png, svg, znzip, report-md, report-html, synthesis-*, print, query-csv, matrix-csv, matrix-xlsx, matrix-ods (2.91+), pdf (2.92+), timeline-csv, map-csv, asset, backup, clipboard-mermaid, clipboard-dot… |
| `dossier:shared` / `dossier:joined` | — | Dossier partage depuis ce poste / rejoint par un lien | |
| `element:created` | elementId | Element cree | `via: 'paste'` pour un collage |
| `element:updated` | elementId | Element modifie | `fields`, `bulk` pour une modification en lot |
| `element:deleted` | elementId | Element supprime | |
| `element:tagAdded` / `element:tagRemoved` | elementId | Tag ajoute / retire | `tagName` |
| `element:merged` | element garde | Fusion | `mergedIds` |
| `link:created` / `link:updated` / `link:deleted` | linkId | Lien cree / modifie / supprime | comme les elements |
| `asset:created` / `asset:deleted` | assetId | Fichier attache (a un element ou un lien) / efface du dossier : `asset:deleted` part quand plus rien ne l'utilise, sa fiche est deja effacee | `asset:deleted` : `filename`, `hash` |
| `comment:created` / `resolved` / `unresolved` / `deleted` | commentId | Commentaire | `targetId` |
| `tag:renamed` | — | Tag renomme dans tout le dossier | `from`, `to`, `elements`, `links` |
| `report:updated` | — | Rapport modifie (les saisies d'une section sont regroupees) | `action`, `sectionId` |
| `query:executed` | — | Requete lancee par l'utilisateur, ou ecrite par les filtres quand le panneau Requete est vide (2.90+) ; pas les relances automatiques | `text` (peut contenir des noms), `elements`, `links` |
| `<pluginId>:<nom>` | libre | Evenement d'un plugin | libre |

### Structure de l'evenement

```typescript
interface PluginEvent {
  type: PluginEventType | `${string}:${string}`;
  dossierId: string;
  entityId?: string;
  timestamp: number;            // Date.now()
  origin: 'local' | 'undo';     // 'undo' : rejoue par annuler / retablir
  meta?: Record<string, unknown>;
}
```

### Exemple : mode event-driven

```javascript
// Remplacer le polling par un listener
api.events.on('dossier:updated', (event) => {
  markDossierDirty(event.dossierId);
  maybeScheduleBackup(event.dossierId);
});

// Reagir a chaque modification d'element
api.events.on('element:updated', (event) => {
  refreshAnalysis(event.dossierId, event.entityId);
});
```

## Services (`api.services`)

### `exportDossier(dossierId)`

Produit un ZIP complet du dossier (meme format que l'export manuel). Appelle les `export:hooks` des plugins.

```javascript
const blob = await api.services.exportDossier(dossierId);
// blob est un Blob ZIP pret a etre uploade ou sauvegarde
```

### `importDossier(blob, options?)`

Importe un ZIP dans un dossier existant ou nouveau.

```javascript
const result = await api.services.importDossier(blob, {
  targetDossierId: existingId,      // optionnel — si absent, cree un nouveau dossier
  positionOffset: { x: 100, y: 0 }, // optionnel — offset pour le merge
  suffix: ' (restauration)',         // optionnel — suffixe au nom du nouveau dossier
  replace: true,                     // optionnel — vide le contenu existant avant d'importer
});

console.log(result.dossierId, result.elementsImported, result.success);
```

Avec `replace: true`, tout le contenu existant (elements, liens, assets, onglets, rapports, vues, pluginData) est supprime avant l'import. La coquille du dossier (ID, nom, metadonnees) est conservee.

### `navigateTo(path)`

Navigation interne react-router. Routes disponibles :
- `/` — Page d'accueil
- `/dossier/:id` — Ouvrir un dossier

```javascript
api.services.navigateTo(`/dossier/${newDossierId}`);
```

## Elements affiches (`api.filterOutcome()`, ZN 2.71+)

Ce que les vues affichent : les elements gardes par le panneau Filtres et par la requete appliquee sur le canvas, comptes comme le font les panneaux Filtres et Requete. Lecture seule ; testez `api.features?.filterOutcome`. Pour un plugin `community`, la permission `stores:view:read` suffit.

```typescript
const { total, shownIds, filterCount, queryCount } = api.filterOutcome();
if (shownIds.length < total) {
  // Les vues sont restreintes : travailler sur shownIds
}
```

## Requetes ZNQuery (`api.query`, ZN 2.88.2+)

Analyse et evalue un texte ZNQuery (la syntaxe du panneau Requete) sur le dossier ouvert, sans rien changer : ni le panneau Requete, ni le canvas, ni l'historique des requetes, ni l'evenement `query:executed`. Testez `api.features?.queryEngine`. Pour un plugin `community`, la permission `stores:dossier:read` suffit ; sans elle, `api.query` est absent.

```typescript
api.query.parse('label CONTAINS "Dupont"');
// { ok: true }
api.query.parse('label CONTAINS');
// { ok: false, error: { message, position, expected? } }

const r = api.query.evaluate('tag = "suspect"', { within: candidateIds });
if ('error' in r) {
  // r.error.position : rang du caractere dans le texte donne
} else {
  // r.elementIds, r.linkIds : tableaux d'identifiants
}

const { fields, operators } = api.query.vocabulary();
```

- `evaluate` donne le resultat du panneau Requete, sur tout le dossier (le panneau, lui, se limite a l'onglet ouvert).
- `within` (tout iterable d'identifiants) garde ces elements et les liens entre deux d'entre eux. La requete est evaluee sur tout le dossier : `WITHIN n HOPS OF`, `from.*` et `to.*` voient aussi les elements hors de `within`.
- Le plugin passe du texte, jamais un arbre : la forme interne des requetes peut evoluer.
- `vocabulary()` liste les champs reserves et les operateurs. Les proprietes libres des elements s'interrogent aussi par leur nom.

### Expressions regulieres trop lentes (ZN 2.97+)

Une condition `MATCHES` s'execute dans la page : une expression qui part en retour arriere sans fin (`/(a+)+$/` sur un long texte) la fige. Testez `api.features?.queryRegexGuard`.

```typescript
const r = await api.query.evaluateAsync(text, { within: candidateIds });
// r.error.message : "Regular expression too slow: /(a+)+$/"
```

- `evaluateAsync` essaie d'abord chaque expression hors de la page, sur le texte du dossier, 2 secondes au plus. Trop lente : la requete n'est pas evaluee, le resultat est une erreur.
- `evaluate` (synchrone) refuse une expression deja jugee trop lente sur ce dossier (par le panneau Requete ou par `evaluateAsync`), mais execute telle quelle une expression jamais essayee.
- Pour une requete ecrite par l'utilisateur ou par un modele de langage, preferez `evaluateAsync`.

## Presence (`api.collab`, ZN 2.90+)

Qui est dans le dossier partage, en lecture seule : rien n'est ecrit dans le dossier ni envoye aux collaborateurs. Testez `api.features?.presence`. Pour un plugin `community`, la permission `collab:read` est necessaire (noms des collaborateurs) ; sans elle, `api.collab` est absent.

```typescript
api.collab.isShared();        // le dossier ouvert est partage
api.collab.getLocalUser();    // { userId, name, color } : l'utilisateur de ce navigateur
api.collab.getRemoteUsers();  // [{ userId, name, color, lastSeen, selection, viewMode }]
api.collab.getPresence();     // { shared, localUser, remoteUsers }

const off = api.collab.onPresenceChange(({ shared, localUser, remoteUsers }) => {
  // partage active ou arrete, arrivee ou depart, nom, couleur, selection ou vue changes
});
off(); // au demontage
```

- `getRemoteUsers()` est vide quand le dossier n'est pas partage. Un utilisateur ouvert dans plusieurs onglets compte une fois (l'entree la plus recente).
- Un utilisateur sans signe de vie depuis 20 s disparait de la liste. `lastSeen` (ms depuis l'epoch) est l'heure du dernier signal recu.
- `onPresenceChange` n'est pas appele pour un mouvement de curseur ni pour un simple signal de vie. Une exception levee par le rappel est journalisee et n'arrete pas les autres.
- `userId` est propre au navigateur (genere au premier lancement), pas un compte : le meme collaborateur sur un autre poste, ou apres avoir vide son navigateur, a un autre `userId`. Le nom vient aussi du navigateur, souvent tire au hasard par ZN (« Brave Loup ») tant que l'utilisateur ne l'a pas change. Pour rattacher un collaborateur a une fiche (annuaire, equipe), faites confirmer le rapprochement par l'utilisateur plutot que de vous fier a `userId` ou au nom.

## Services entre plugins (`api.pluginServices`, ZN 2.64+)

Un plugin peut offrir un service aux autres plugins, et utiliser celui d'un autre plugin lorsqu'il est present. ZN ne fait que tenir le registre : il n'appelle jamais un service lui-meme. Testez `api.features?.pluginServices` avant de vous en servir. Pour un plugin `community`, la permission `pluginServices` est necessaire.

```javascript
// Fournisseur : le nom commence par l'identifiant du plugin
const handle = api.pluginServices.provide('mark-neurone:anchors', {
  version: 1,
  anchorPassage: async (req) => { /* ... */ },
});
handle.changed();  // ce que le service offre a change (licence...) : les consommateurs sont prevenus
handle.revoke();   // retire le service

// Consommateur : le service, ou undefined s'il est absent ou si son plugin est desactive
const anchors = api.pluginServices.get('mark-neurone:anchors');
if (anchors && anchors.version >= 1) {
  try {
    await anchors.anchorPassage({ /* ... */ });
  } catch (err) {
    console.warn('service indisponible', err);  // revenir au comportement sans le service
  }
}

// Dans un composant React : rendu a nouveau quand un service apparait, disparait ou change
const extraction = api.pluginServices.use('oneneurone:extraction');
```

- Le nom d'un service commence par l'identifiant du plugin qui le fournit (`<pluginId>:nom`). Le premier plugin qui fournit un nom le garde.
- Un service est un objet avec un champ `version` numerique. Le consommateur verifie la version qu'il connait et appelle le service dans un `try/catch`.
- Le service d'un plugin desactive n'est pas renvoye. `subscribe(cb)` et `getVersion()` permettent de suivre les changements hors de React.

## Toast / Notifications (`api.toast`)

API simplifiee pour les notifications utilisateur. Preferable a l'acces direct au store UI.

```javascript
api.toast.success('Sauvegarde terminee');
api.toast.error('Echec de la connexion', { duration: 0 });  // persistant
api.toast.warning('Espace disque faible');
api.toast.info('Synchronisation en cours...');

// Fermer un toast par ID
const id = api.toast.info('Traitement...', { duration: 0 });
// ... plus tard
api.toast.dismiss(id);
```

**Durees par defaut :** `error` = 0 (persistant), les autres = 3000ms.

## Version et fonctionnalites (`api.version`, `api.features`)

`api.version` donne la version de ZeroNeurone (semver). Pour savoir si une fonction existe, tester plutot `api.features` :

```javascript
if (api.features?.sourceLinks) {
  // ZN affiche les liens Markdown des champs Source
}
```

### Liens dans les champs Source (`features.sourceLinks`)

Le champ Source d'un element, d'un lien ou d'un evenement reste une chaine. ZN y affiche comme liens cliquables les liens Markdown dont la cible est autorisee :

| Cible | Au clic |
|---|---|
| `https://…`, `http://…` | Ouvre un nouvel onglet (une URL nue dans le texte est aussi un lien) |
| `asset:<hash>` | Ouvre l'apercu du document du dossier dont le SHA-256 commence par `<hash>` (hash complet ou au moins 8 caracteres hexadecimaux) |

```text
[Piece 12](asset:3fa1c2d9)
[Article](https://exemple.fr/a)
```

**Une source par ligne** : le separateur est le retour a la ligne (`\n`), y compris pour la fusion d'elements. Un `;` n'a pas de role particulier. Toute autre cible reste du texte. Un `asset:` absent du dossier s'affiche grise, sans lien. Le hash est stable a l'export/import, contrairement aux identifiants. Un `]` dans le libelle s'ecrit `\]`.

## Chiffrement at-rest

Si ZeroNeurone a le chiffrement at-rest activé, les plugins qui stockent leurs propres données sensibles dans une base Dexie peuvent participer au même chiffrement. La DEK (Data Encryption Key) ne leur est jamais transmise brute — l'API expose un middleware opaque à appliquer sur leur instance Dexie.

### API disponible

L'objet `api.encryption` (disponible dans les plugins externes via `register(api)`) fournit :

| Méthode | Description |
|---------|-------------|
| `applyToDatabase(dexieInstance, tables)` | Applique le middleware de chiffrement ZN sur une instance Dexie externe. No-op si chiffrement inactif ou session verrouillée. |
| `onReady(cb)` | Callback appelé quand la DEK est disponible (après unlock ou démarrage sans chiffrement). Appelé immédiatement si déjà prêt. Retourne une fonction de désinscription. |
| `onLock(cb)` | Callback appelé quand la session est verrouillée (DEK effacée). Retourne une fonction de désinscription. |
| `isEnabled()` | `true` si le chiffrement est activé dans ZeroNeurone. |
| `onBeforeDisable(cb)` | Callback appelé (et awaité) juste avant que ZN désactive le chiffrement et recharge la page. Permet de déchiffrer les données du plugin avant redémarrage. |

### Cycle de vie recommandé

```javascript
export function register(api) {
  const { db: myDb } = initMyPluginDb();
  const ENCRYPTED_TABLES = ['conversations', 'results'];
  let middlewareInstalled = false;

  // 1. Appliquer le middleware quand la DEK est disponible
  const unlistenReady = api.encryption.onReady(() => {
    if (middlewareInstalled) return;
    api.encryption.applyToDatabase(myDb, ENCRYPTED_TABLES);
    middlewareInstalled = true;
    // Migrer les données existantes non chiffrées (idempotent)
    migrateExistingData(myDb, ENCRYPTED_TABLES);
  });

  // 2. Fermer la DB à la session verrouillée (données inaccessibles)
  const unlistenLock = api.encryption.onLock(() => {
    myDb.close();
    middlewareInstalled = false;
  });

  // 3. Déchiffrer les données quand ZN désactive le chiffrement
  const unlistenDisable = api.encryption.onBeforeDisable(async (decryptRecord) => {
    for (const tableName of ENCRYPTED_TABLES) {
      const records = await myDb[tableName].toArray();
      const plainRecords = records.map(decryptRecord);
      await writeViaRawIDB(myDb.name, tableName, plainRecords);
    }
  });

  // Cleanup si le plugin est désinscrit
  return () => {
    unlistenReady();
    unlistenLock();
    unlistenDisable();
  };
}
```

### Idempotence de la migration

Le middleware de chiffrement ZN détecte les champs déjà chiffrés (préfixe `__zn_enc__:`) et ne les re-chiffre pas. Il est donc sûr d'appeler `bulkPut` sur des données partiellement chiffrées — par exemple lors de la première activation du chiffrement sur des données préexistantes.

### Données non chiffrées

Si votre plugin stocke des données dans `api.pluginData` (la table générique de ZN), celles-ci sont chiffrées automatiquement par le middleware ZN — aucune action nécessaire. Seules les bases Dexie **gérées par le plugin lui-même** nécessitent une intégration explicite.

Pour l'architecture cryptographique complète, voir [encryption-fr.md](encryption-fr.md).

## Internationalisation (i18n)

Les plugins gerent leurs propres traductions. Utilisez `i18next.addResourceBundle()` dans votre fonction d'init :

```typescript
import i18n from 'i18next';

export function initMyPlugin() {
  // Ajouter les traductions
  i18n.addResourceBundle('en', 'myPlugin', {
    menuLabel: 'Analyze with MyPlugin',
    panelTitle: 'MyPlugin Results',
  });
  i18n.addResourceBundle('fr', 'myPlugin', {
    menuLabel: 'Analyser avec MyPlugin',
    panelTitle: 'Resultats MyPlugin',
  });

  // Enregistrer les extensions du plugin...
}
```

Puis utilisez `useTranslation('myPlugin')` dans vos composants.

## Regles de design

Respectez strictement les regles de design ZN :

- Pas d'emojis dans l'UI
- Pas de rounded-xl/2xl (utiliser `rounded` uniquement)
- Pas de shadow-lg/xl (sauf modals)
- Pas de degrades ni d'animations decoratives
- Icones monochromes (Lucide React, 16px par defaut, 14px dans les toolbars)
- Affichage dense de l'information
- Un seul bouton bleu primaire par ecran max
- Police systeme uniquement

Voir [design-guidelines-v1.md](design-guidelines-v1.md) pour les specifications completes.

### Classes Tailwind dans un plugin compile

La feuille de style de ZN ne contient que les classes Tailwind presentes dans les sources de ZN. Une classe utilisee seulement par un plugin (`max-w-[80%]`, `whitespace-pre-line`, `ml-8`...) n'existe pas une fois le plugin compile charge dans ZN, alors qu'elle s'affiche en dev, ou le serveur parcourt les sources du plugin. Le plugin embarque donc ses propres utilitaires :

```css
/* src/plugin-utilities.css : utilitaires des sources du plugin, avec le theme de ZN */
@reference "../../zeroneurone/src/index.css";
@import "tailwindcss/utilities.css" layer(utilities.plugin) source(none);
@source "./";
```

```typescript
// vite.config.plugin.ts
import tailwindcss from '@tailwindcss/vite';
// plugins: [react(), tailwindcss()],

// src/plugin-external.ts : injection une seule fois, a l'enregistrement
import utilitiesCss from './plugin-utilities.css?inline';
function injectUtilities() {
  if (document.getElementById('mon-plugin-utilities')) return;
  const style = document.createElement('style');
  style.id = 'mon-plugin-utilities';
  style.textContent = utilitiesCss;
  document.head.appendChild(style);
}
```

`@reference` donne acces au theme de ZN sans l'emettre : les classes utilisent les variables CSS de ZN (couleurs, mode sombre). Ni preflight ni valeurs du theme ne sont embarques. Sans les types de Vite, declarer le module : `declare module '*.css?inline' { const css: string; export default css; }`.

La sous-couche `utilities.plugin` est indispensable : dans `layer(utilities)`, la feuille du plugin, injectee apres celle de ZN, ferait passer ses classes avant celles de ZN (un `.hidden` du plugin masquerait le `hidden lg:flex` du header de ZN). Dans une sous-couche, les classes de ZN l'emportent toujours, et celles que seul le plugin utilise s'appliquent.

## Gestion des erreurs

ZN encapsule toutes les interactions avec les plugins dans des try/catch. Cependant, vous devriez quand meme gerer les erreurs proprement :

| Scenario | Comportement ZN |
|----------|-----------------|
| `action()` lance une exception | Erreur interceptee, loguee, l'app continue |
| `visible()` lance une exception | Traite comme `false`, pas de crash |
| `onExport()` lance une exception | Avertissement logue, l'export continue |
| `onImport()` lance une exception | Avertissement logue, l'import continue |
| Nom d'icone invalide | Aucune icone affichee, pas de crash |
| Meme `id` enregistre deux fois | Les deux s'affichent (c'est votre responsabilite) |
| Plugin enregistre apres le montage React | `usePlugins` declenche un re-render via `useSyncExternalStore` |

## Reference API

### `registerPlugin(slot, extension, pluginId?)`

Enregistre une extension dans un slot. Le parametre optionnel `pluginId` lie cette extension a un plugin enregistre dans `home:card`, activant la fonctionnalite de desactivation/activation.

```typescript
function registerPlugin<K extends keyof PluginSlots>(
  slot: K,
  extension: PluginSlots[K][number],
  pluginId?: string
): void;
```

### `registerPlugins(slot, extensions)`

Enregistre plusieurs extensions d'un coup.

```typescript
function registerPlugins<K extends keyof PluginSlots>(
  slot: K,
  extensions: PluginSlots[K][number][]
): void;
```

### `unregisterPlugin(slot, predicate)`

Retire la premiere extension correspondant au predicat d'un slot. Utile pour les plugins dynamiques qui doivent se nettoyer.

```typescript
function unregisterPlugin<K extends keyof PluginSlots>(
  slot: K,
  predicate: (ext: PluginSlots[K][number]) => boolean
): void;
```

**Exemple :**

```typescript
// Retirer un plugin de panneau par id
unregisterPlugin('panel:right', (p) => p.id === 'my-plugin-panel');
```

### `getPlugins(slot)`

Recupere toutes les extensions d'un slot (retourne un tableau readonly). A utiliser en dehors des composants React.

```typescript
function getPlugins<K extends keyof PluginSlots>(
  slot: K
): Readonly<PluginSlots[K]>;
```

### `clearAllPlugins()`

Supprime toutes les extensions enregistrees (utile pour les tests).

```typescript
function clearAllPlugins(): void;
```

### `usePlugins(slot)`

Hook React pour la consommation reactive d'un slot. Re-render quand le slot change.

```typescript
function usePlugins<K extends keyof PluginSlots>(
  slot: K
): Readonly<PluginSlots[K]>;
```

## Exemple complet de plugin

Voici un plugin complet qui ajoute une fonctionnalite d'enrichissement OSINT :

```typescript
// src/plugins/osintPlugin.ts
import { registerPlugin } from '../plugins/pluginRegistry';
import { db } from '../db/database';
import i18n from 'i18next';
import type { PanelPluginProps, ReportToolbarPluginProps } from '../types/plugins';

// ─── i18n ────────────────────────────────────────────────────

const translations = {
  en: {
    menuEnrich: 'OSINT Enrichment',
    panelTitle: 'OSINT Results',
    shortcutDesc: 'Open OSINT panel',
    noResults: 'No results yet. Right-click an element to enrich.',
  },
  fr: {
    menuEnrich: 'Enrichissement OSINT',
    panelTitle: 'Resultats OSINT',
    shortcutDesc: 'Ouvrir le panneau OSINT',
    noResults: 'Aucun resultat. Clic droit sur un element pour enrichir.',
  },
};

// ─── Composants ──────────────────────────────────────────────

function OsintPanel({ dossierId }: PanelPluginProps) {
  // Votre UI de panneau ici
  return <div className="p-4 text-sm">Resultats OSINT pour {dossierId}</div>;
}

// ─── Init ────────────────────────────────────────────────────

export function initOsintPlugin() {
  // i18n
  for (const [lang, bundle] of Object.entries(translations)) {
    i18n.addResourceBundle(lang, 'osint', bundle);
  }

  // Menu contextuel : enrichir l'element selectionne
  registerPlugin('contextMenu:element', {
    id: 'osint-enrich',
    label: 'Enrichissement OSINT',
    icon: 'Search',
    separator: true,
    action: async (ctx) => {
      const elementId = ctx.elementIds[0];
      // Appel API OSINT, stocker les resultats dans pluginData...
      await db.pluginData.put({
        pluginId: 'osint',
        dossierId: ctx.dossierId,
        key: `result-${elementId}`,
        value: { /* donnees d'enrichissement */ },
      });
    },
    visible: (ctx) => ctx.elementIds.length === 1,
  });

  // Onglet panneau lateral
  registerPlugin('panel:right', {
    id: 'osint-panel',
    label: 'OSINT',
    icon: 'Search',
    component: OsintPanel,
  });

  // Raccourci clavier
  registerPlugin('keyboard:shortcuts', {
    keys: 'ctrl+shift+o',
    action: () => {
      // Basculer la visibilite du panneau OSINT
    },
    description: 'Ouvrir le panneau OSINT',
    scope: 'global',
  });

  // Hooks export/import
  registerPlugin('export:hooks', {
    name: 'osint',
    onExport: async (zip, dossierId) => {
      const data = await db.pluginData
        .where({ pluginId: 'osint', dossierId })
        .toArray();
      if (data.length > 0) {
        zip.file('plugins/osint.json', JSON.stringify(data));
      }
    },
  });

  registerPlugin('import:hooks', {
    name: 'osint',
    onImport: async (zip, dossierId) => {
      const file = zip.file('plugins/osint.json');
      if (!file) return;
      const data = JSON.parse(await file.async('string'));
      for (const row of data) {
        await db.pluginData.put({ ...row, dossierId });
      }
    },
  });
}
```

## Structure des fichiers

```
src/
├── plugins/
│   ├── pluginRegistry.ts    # Registre + API
│   ├── usePlugins.ts        # Hook React
│   └── myPlugin.ts          # Votre/vos plugin(s)
├── types/
│   └── plugins.ts           # Definitions de types plugins
└── main.tsx                 # Init plugins avant le montage React
```

## Desactivation des plugins

Les utilisateurs peuvent desactiver des plugins depuis la section "Extensions" de la page d'accueil. Quand un plugin est desactive, ses contributions a TOUS les slots sont filtrees.

### Fonctionnement

Pour que la desactivation fonctionne sur tous les slots, ZN doit savoir quelles extensions appartiennent a quel plugin. Trois mecanismes, par ordre de priorite :

**1. Troisieme argument de `registerPlugin`** (requis pour les slots `ComponentType`) :

```typescript
const PLUGIN_ID = 'my-plugin';

registerPlugin('home:card', { id: PLUGIN_ID, ... });
registerPlugin('home:actions', MyActionComponent, PLUGIN_ID);
registerPlugin('home:banner', MyBannerComponent, PLUGIN_ID);
registerPlugin('header:right', MyHeaderButton, PLUGIN_ID);
registerPlugin('app:global', MyGlobalOverlay, PLUGIN_ID);
registerPlugin('report:toolbar', MyToolbar, PLUGIN_ID);
```

**2. Champ `pluginId` sur les objets d'extension** :

```typescript
registerPlugin('contextMenu:element', {
  id: 'my-action',
  label: 'Analyser',
  icon: 'Brain',
  pluginId: 'my-plugin',  // ← lie au id de home:card
  action: (ctx) => { ... },
});

registerPlugin('panel:right', {
  id: 'my-panel',
  label: 'Mon Panneau',
  icon: 'Brain',
  pluginId: 'my-plugin',  // ← lie au id de home:card
  component: MyPanelComponent,
});
```

**3. Automatique pour `home:card`** : Le champ `id` de `HomeCardRegistration` est l'identifiant canonique du plugin. Aucune configuration supplementaire necessaire.

### Bonne pratique

Utilisez une constante partagee pour l'ID de votre plugin :

```typescript
export const PLUGIN_ID = 'my-plugin';

// Toutes les inscriptions referencent le meme ID
registerPlugin('home:card', { id: PLUGIN_ID, name: '...', ... });
registerPlugin('header:right', MyHeaderButton, PLUGIN_ID);
registerPlugin('contextMenu:element', { ..., pluginId: PLUGIN_ID });
registerPlugin('keyboard:shortcuts', { ..., pluginId: PLUGIN_ID });
registerPlugin('export:hooks', { ..., pluginId: PLUGIN_ID });
```

### API

```typescript
import { isPluginDisabled } from '../plugins/pluginRegistry';

// Verifier si votre plugin est desactive (utile pour la logique conditionnelle)
if (isPluginDisabled('my-plugin')) return;
```

## Tableau de reference des slots

| Slot | Type | Props/Interface | Emplacement |
|------|------|-----------------|-------------|
| `header:right` | `ComponentType` | aucune | Toolbar du header |
| `home:actions` | `ComponentType<HomeActionsProps>` | `{ context: 'landing' \| 'dossiers' }` | Page d'accueil (footer landing + toolbar liste) |
| `home:banner` | `ComponentType` | aucune | Page d'accueil (pleine largeur, au-dessus du hero/liste) |
| `home:card` | `HomeCardRegistration` | metadonnees structurees | Section "Extensions" de la landing |
| `app:global` | `ComponentType` | aucune | Toujours monte a la racine de l'app, independant de la page |
| `panel:right` | `PanelPluginRegistration` | `{ dossierId }` | Onglets du panneau lateral |
| `contextMenu:element` | `ContextMenuExtension` | `MenuContext` | Clic droit sur element |
| `contextMenu:link` | `ContextMenuExtension` | `MenuContext` | Clic droit sur lien |
| `contextMenu:canvas` | `ContextMenuExtension` | `MenuContext` | Clic droit sur canvas |
| `report:toolbar` | `ComponentType<ReportToolbarPluginProps>` | `{ dossierId }` | Toolbar du panneau rapport |
| `report:sectionActions` | `ComponentType<ReportSectionPluginProps>` | `{ sectionId, dossierId }` | Header de section rapport |
| `keyboard:shortcuts` | `KeyboardShortcut` | — | Handler keydown global |
| `export:hooks` | `ExportHook` | `(zip, dossierId)` | Export ZIP |
| `import:hooks` | `ImportHook` | `(zip, dossierId)` | Import ZIP |
| `source:scheme` | `SourceSchemeExtension` | `(value, { dossierId })` | Champs Source (liens `schema:`) |

## Plugins externes (chargement local)

Les plugins externes sont des fichiers JavaScript autonomes places dans le dossier `plugins/` a cote de l'application. Ils sont charges dynamiquement au demarrage — aucune recompilation necessaire. Pas d'acces internet, pas de telechargement — l'administrateur controle ce qui est deploye.

### Fonctionnement

1. Au demarrage, ZN recupere `/plugins/manifest.json`
2. Pour chaque entree, ZN importe dynamiquement le fichier JS
3. La fonction `register(api)` de chaque plugin est appelee avec l'API ZN
4. React se monte apres le chargement de tous les plugins — `usePlugins()` retourne les bonnes donnees des le premier rendu

Si `manifest.json` est absent ou vide, l'application demarre normalement sans impact.

### Format du manifeste

Depuis la v2.39.0, ZN supporte le **manifest v2** avec niveaux de confiance et permissions. Le manifest v1 (sans `manifestVersion`) reste compatible — tous les plugins recoivent l'API complete.

#### Manifest v2

```json
{
  "manifestVersion": "2",
  "plugins": [
    {
      "id": "my-plugin",
      "file": "my-plugin.js",
      "integrity": "a1b2c3d4...",
      "trust": "community",
      "permissions": [
        "stores:dossier:read",
        "stores:selection:read",
        "pluginData:readwrite",
        "events:subscribe",
        "toast",
        "slots:ui"
      ]
    }
  ]
}
```

| Champ | Requis | Description |
|-------|--------|-------------|
| `manifestVersion` | Non | `"2"` pour activer les niveaux de confiance. Absent = v1 (retrocompatible). |
| `id` | Oui | Identifiant unique du plugin |
| `file` | Oui | Nom du fichier JS relatif a `/plugins/` |
| `name` | Non | Nom d'affichage (utilise dans la carte auto-generee) |
| `description` | Non | Description courte |
| `integrity` | Non | Hash SHA-256 hexadecimal du fichier JS. Si defini, ZN verifie le contenu avant execution. |
| `trust` | Non | `"trusted"` (API complete) ou `"community"` (API filtree). Absent = `"community"`. |
| `permissions` | Non | Permissions demandees (pertinent uniquement pour `community`). Absent = jeu minimal par defaut. |
| `required` | Non | `true` : plugin impose par l'hebergeur. Toujours active, sans interrupteur dans la liste des extensions ; si son fichier manque, si son empreinte ne correspond pas ou si `register()` echoue, l'application ne demarre pas et affiche un ecran « Extension obligatoire indisponible » (ZN 2.84+). |

#### Niveaux de confiance

| Niveau | Comportement |
|--------|-------------|
| `trusted` | API complete, aucun filtrage. Reserve aux plugins signes YPSI. |
| `community` | API filtree selon les `permissions` declarees. Les champs non autorises sont absents de l'objet `api`. |

#### Permissions disponibles

**Stores (lecture seule) :** `stores:dossier:read`, `stores:selection:read`, `stores:view:read`, `stores:report:read`, `stores:insights:read`, `stores:query:read`, `stores:tagSet:read`, `stores:tab:read`, `stores:ui:read`

**Stores (lecture + ecriture) :** `stores:dossier:write`, `stores:report:write`, `stores:tagSet:write`, `stores:tab:write`, `stores:ui:write`

**Donnees :** `repositories:read`, `repositories:write`, `pluginData:readwrite`, `db:direct`

**Events & notifications :** `events:subscribe`, `toast`, `ui`

**Services :** `services:export`, `services:import`, `services:navigate`, `pluginServices` (services entre plugins)

**Collaboration :** `collab:read` (presence dans le dossier partage, `api.collab`)

**Acces avances :** `fileService`, `encryption`, `network:fetch`, `writeLock`

**Slots UI :** `slots:ui`, `slots:contextMenu`, `slots:keyboard`, `slots:exportImport`

Un plugin `community` sans champ `permissions` recoit le jeu minimal par defaut : `stores:dossier:read`, `stores:selection:read`, `stores:view:read`, `stores:ui:write`, `pluginData:readwrite`, `events:subscribe`, `toast`, `ui`, `slots:ui`, `slots:contextMenu`.

Un plugin avec `stores:dossier:read` (sans `write`) recoit un store en lecture seule — les actions (comme `createElement`, `deleteElement`) sont remplacees par des no-ops qui loguent une erreur en console.

#### Manifest v1 (retrocompatible)

```json
{
  "plugins": [
    { "id": "my-plugin", "file": "my-plugin.js" }
  ]
}
```

Un manifest sans `manifestVersion` est traite comme v1. Tous les plugins recoivent l'API complete (comportement identique a ZN < 2.39.0). Un avertissement console encourage la migration vers v2.

#### Generer le hash d'integrite

```bash
# Avec le script ZN :
node scripts/plugin-hash.mjs plugins/my-plugin.js

# Ou directement :
sha256sum plugins/my-plugin.js | cut -d' ' -f1
```

Placez ce fichier dans `dist/plugins/manifest.json` (ou `public/plugins/manifest.json` en developpement).

### Format d'un fichier plugin

Chaque plugin est un module ES qui exporte une fonction `register` :

```javascript
// plugins/my-plugin.js
export function register(api) {
  const { registerPlugin, React, icons } = api;

  // Enregistrer la carte sur la page d'accueil
  registerPlugin('home:card', {
    id: 'my-plugin',
    name: 'Mon Plugin',
    description: 'Ce que fait ce plugin.',
    icon: 'Brain',
    version: '1.0.0',
  });

  // S'enregistrer dans d'autres slots avec pluginId pour la desactivation
  registerPlugin('contextMenu:element', {
    id: 'my-plugin-action',
    label: 'Mon Action',
    icon: 'Brain',
    pluginId: 'my-plugin',
    action: (ctx) => { console.log('Selection:', ctx.elementIds); },
  });
}
```

### Surface de l'API

L'objet `api` passe a `register()` fournit :

**Enregistrement de plugins :**

| Propriete | Description |
|-----------|-------------|
| `registerPlugin(slot, extension, pluginId?)` | Enregistrer une extension dans un slot |
| `registerPlugins(slot, extensions, pluginId?)` | Enregistrer plusieurs extensions d'un coup |
| `isPluginDisabled(id)` | Verifier si un plugin est desactive |

**React & UI :**

| Propriete | Description |
|-----------|-------------|
| `React` | L'instance React de l'app (meme instance — les hooks fonctionnent) |
| `icons` | Toutes les icones lucide-react |
| `i18n` | Instance i18next (`addResourceBundle`, `t()`) |

**Stores Zustand (lecture/ecriture de l'etat applicatif) :**

| Propriete | Description |
|-----------|-------------|
| `stores.useDossierStore` | Elements, liens, assets, commentaires, actions CRUD |
| `stores.useSelectionStore` | Selection canvas courante (IDs elements/liens) |
| `stores.useViewStore` | ID dossier courante, viewport, filtres |
| `stores.useReportStore` | Sections de rapport, ajout/modification/suppression |
| `stores.useInsightsStore` | Analyse de graphe : clusters, centralite, ponts |
| `stores.useQueryStore` | Requete appliquee sur le canvas : elements et liens trouves |
| `stores.useTagSetStore` | TagSets : creation, modification, proprietes suggerees |
| `stores.useTabStore` | Onglets canvas : creation, renommage, membres |
| `stores.useUIStore` | Etat UI. Notifications : `api.toast` (`toasts`, `openModal` et `closeModal` n'ont aucun effet ; une modale de plugin se rend dans le slot `app:global`) |

Seuls les membres declares dans `types/plugin-api.d.ts` sont stables. Les stores exposent d'autres champs et fonctions internes : ils peuvent changer ou disparaitre d'une version a l'autre sans preavis (plusieurs, jamais appeles, ont ete retires apres la 2.87.0 : `openSidePanel`, `toggleSidePanel`, `panTo`, `clearElementSelection`, `toggleFilter`...). Pour ouvrir l'onglet d'un plugin, utiliser `setSidePanelTab(id)` de `useUIStore`.

**Repositories base de donnees (acces DB direct) :**

| Propriete | Description |
|-----------|-------------|
| `repositories.elementRepository` | `getByDossier(id)`, `getById(id)`, etc. |
| `repositories.linkRepository` | `getByDossier(id)`, `getById(id)`, etc. |
| `repositories.dossierRepository` | `getAll()`, `getById(id)` |

**Services & utilitaires :**

| Propriete | Description |
|-----------|-------------|
| `db` | Instance Dexie (acces direct IndexedDB) |
| `fileService` | Gestion fichiers OPFS (`getAssetFile`, `getAssetUrl`, `extractAssetText`) |
| `generateUUID()` | Generer un UUID v4 |
| `pluginData.get(dossierId, key)` | Lire depuis le stockage persistant (pluginId auto-injecte) |
| `pluginData.set(dossierId, key, value)` | Ecrire dans le stockage persistant |
| `pluginData.remove(dossierId, key)` | Supprimer du stockage persistant |
| `pluginData.getGlobal(key)` | Lire une donnee globale (hors dossier) |
| `pluginData.setGlobal(key, value)` | Ecrire une donnee globale |
| `pluginData.removeGlobal(key)` | Supprimer une donnee globale |
| `pluginId` | L'ID du plugin (depuis le manifeste) |

> **Fichiers du dossier** — ajouter un fichier avec `addAsset(elementId, file)` ou `addLinkAsset(linkId, file)` du `dossierStore`, qui l'attache a un element ou un lien. Un fichier que rien n'utilise (ni element, ni lien, ni image, ni source `asset:<hash>`) apparait dans la liste « Fichiers inutilisés » (panneau du dossier, section Retention) et peut etre efface par l'utilisateur. Un plugin ne doit donc pas garder de fichier dans `db.assets` sans l'attacher : ses donnees propres vont dans `pluginData`.

**Services (export, import, navigation) :**

| Propriete | Description |
|-----------|-------------|
| `services.exportDossier(dossierId)` | Produit un ZIP complet du dossier (retourne `Promise<Blob>`) |
| `services.importDossier(blob, options?)` | Importe un ZIP dans un dossier existant ou nouveau |
| `services.navigateTo(path)` | Navigation interne react-router (`/`, `/dossier/:id`) |

**Bus d'evenements (reagir aux changements de donnees) :**

| Propriete | Description |
|-----------|-------------|
| `events.on(eventType, callback)` | S'abonner a un evenement. Retourne une fonction unsubscribe |
| `events.onAny(callback)` | Recevoir tous les evenements, ceux des plugins compris (ZN 2.83+) |
| `events.emit(type, dossierId, meta?, entityId?)` | Emettre un evenement `<pluginId>:<nom>` (ZN 2.83+) |

**Toast / Notifications :**

| Propriete | Description |
|-----------|-------------|
| `toast.success(message, options?)` | Notification de succes (duree par defaut : 3000ms) |
| `toast.error(message, options?)` | Notification d'erreur (duree par defaut : persistant) |
| `toast.warning(message, options?)` | Notification d'avertissement |
| `toast.info(message, options?)` | Notification d'information |
| `toast.dismiss(id)` | Fermer un toast par son ID |

**Chiffrement at-rest :**

| Propriete | Description |
|-----------|-------------|
| `encryption.applyToDatabase(dexieInstance, tables)` | Appliquer le middleware de chiffrement ZN sur une Dexie externe |
| `encryption.onReady(cb)` | Callback quand la DEK est disponible. Retourne unlisten |
| `encryption.onLock(cb)` | Callback quand la session est verrouillée. Retourne unlisten |
| `encryption.isEnabled()` | Vrai si le chiffrement est actif |
| `encryption.isUnlocked()` | Vrai si la DEK est deverrouillee (disponible en memoire) |
| `encryption.encrypt(plaintext)` | Chiffre un ArrayBuffer avec la DEK (AES-256-GCM). Rejette si session verrouillee |
| `encryption.decrypt(ciphertext)` | Dechiffre un ArrayBuffer produit par `encrypt()`. Rejette si session verrouillee |
| `encryption.onBeforeDisable(cb)` | Callback avant désactivation du chiffrement (pour déchiffrer les données du plugin) |

**Types TypeScript :** Copiez `src/types/plugin-api.d.ts` dans votre projet plugin pour les definitions de types completes (`PluginAPI`, `Element`, `Link`, `ReportSection`, etc.).

### Composants React sans JSX

Les plugins externes sont du JavaScript pur — pas de transpilation JSX. Utilisez `React.createElement` directement :

```javascript
export function register(api) {
  const { registerPlugin, React } = api;
  const h = React.createElement;

  function MyPanel({ dossierId }) {
    const [count, setCount] = React.useState(0);

    return h('div', { className: 'p-4 text-sm' },
      h('p', null, 'Dossier: ' + dossierId),
      h('button', {
        className: 'px-2 py-1 text-xs bg-bg-secondary border border-border-default rounded',
        onClick: () => setCount(c => c + 1),
      }, 'Clics: ' + count)
    );
  }

  registerPlugin('panel:right', {
    id: 'my-panel',
    label: 'Mon Panneau',
    icon: 'Brain',
    pluginId: 'my-plugin',
    component: MyPanel,
  });
}
```

### Plugins pre-compiles (avec JSX)

Pour des plugins plus complexes, utilisez un bundler (Vite, esbuild, Rollup) avec les bibliotheques partagees marquees comme externes. ZN expose `React`, `ReactDOM`, le JSX runtime et `Dexie` en global avant de charger les plugins — les imports nus doivent simplement etre rediriges vers les globales.

**Important — Les dependances partagees doivent etre externalisees :**

ZN et votre plugin doivent partager une seule instance de ces bibliotheques. Si votre bundler les inline dans le bundle du plugin, vous obtiendrez des erreurs a l'execution (ex: "Two different versions of Dexie loaded", hooks React casses).

| Bibliotheque | ZN reecrit `from "..."` | Doit etre `external` dans le bundler |
|--------------|-------------------------|--------------------------------------|
| `react` | Oui | **Oui** |
| `react-dom` | Oui | **Oui** |
| `react/jsx-runtime` | Oui | **Oui** |
| `react/jsx-dev-runtime` | Oui | **Oui** |
| `dexie` | Oui | **Oui** |

Le chargeur de plugins de ZN reecrit automatiquement les imports nus (`from "react"`, `from "dexie"`, etc.) vers des shims Blob URL qui pointent vers les instances de l'application. Mais cela ne fonctionne que si votre bundler **conserve les imports nus** — s'il inline le code de la bibliotheque, ZN ne peut pas l'intercepter.

**Config Vite pour le plugin :**

```javascript
// vite.config.js
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    lib: {
      entry: 'src/index.tsx',
      formats: ['es'],
      fileName: 'my-plugin',
    },
    rollupOptions: {
      external: [
        'react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime',
        'dexie',
      ],
    },
  },
});
```

Avec `external` configure, votre bundler conserve `from "react"` et `from "dexie"` tels quels dans la sortie. ZN les reecrit ensuite vers des shims Blob URL au moment du chargement.

**Point d'entree du plugin :**

```typescript
// src/index.tsx
import { useState } from 'react';  // conserve comme import nu → ZN reecrit vers son React
import Dexie from 'dexie';          // conserve comme import nu → ZN reecrit vers son Dexie

export function register(api: any) {
  const { registerPlugin } = api;
  // ... utiliser le JSX, les hooks React et Dexie normalement
}
```

**Pourquoi c'est necessaire :** Les plugins sont charges via Blob URL (`fetch` + `import(blobUrl)`). Dans ce contexte, les imports nus comme `import React from 'react'` ou `import Dexie from 'dexie'` ne peuvent pas etre resolus par le systeme de modules. Le chargeur de ZN les reecrit vers des shims Blob URL qui re-exportent depuis les globales definies avant le chargement de tout plugin. Si votre bundler inline ces bibliotheques, vous obtenez des instances dupliquees et des erreurs a l'execution.

### Deploiement

1. Buildez votre plugin en module ES `.js`
2. Copiez-le dans `dist/plugins/` (a cote de l'app ZN)
3. Ajoutez une entree dans `dist/plugins/manifest.json` (voir "Format du manifeste" pour v1 ou v2)
4. Si vous utilisez l'integrite, generez le hash : `node scripts/plugin-hash.mjs dist/plugins/my-plugin.js`
5. Rechargez l'application

Pour les plugins YPSI du monorepo, utilisez directement :
```bash
npm run build:plugins    # Build tous les plugins + copie + generation manifest v2
npm run dev:plugins      # Build plugins + lance le dev server
npm run rehash:plugins   # Copie + rehash sans rebuild (si deja builde)
```

### Gestion des erreurs

- Si `manifest.json` est absent (404) : l'app demarre normalement, pas d'erreur
- Si un fichier plugin ne charge pas : avertissement logue, les autres plugins chargent
- Si `register()` leve une exception : avertissement logue, les autres plugins chargent
- Les erreurs de plugins ne font jamais crasher l'application

### Modales de plugins (createPortal)

Les plugins externes ne peuvent pas ajouter de composants a la racine React. Pour afficher des modales ou des overlays, utilisez `React.createPortal` pour projeter dans `document.body` :

```javascript
export function register(api) {
  const { registerPlugin, React } = api;
  const { useState, createElement: h } = React;
  const { createPortal } = await import('react-dom');

  function MyHeaderButton() {
    const [showModal, setShowModal] = useState(false);

    return h(React.Fragment, null,
      h('button', { onClick: () => setShowModal(true) }, 'Ouvrir'),
      showModal && createPortal(
        h('div', { className: 'fixed inset-0 z-50 flex items-center justify-center bg-black/30' },
          h('div', { className: 'bg-bg-primary border border-border-default rounded shadow-lg p-6 max-w-md' },
            h('p', null, 'Contenu de la modale'),
            h('button', { onClick: () => setShowModal(false) }, 'Fermer')
          )
        ),
        document.body
      )
    );
  }

  registerPlugin('header:right', MyHeaderButton, 'my-plugin');
}
```

### Alias legacy (retrocompatibilite)

Depuis la v2.20.0, ZN a renomme "Investigation" en "Dossier" partout. Pour eviter de casser les plugins existants, des alias temporaires sont exposes :

| Ancien nom | Nouveau nom | Support |
|------------|-------------|---------|
| `stores.useInvestigationStore` | `stores.useDossierStore` | Alias disponible |
| `repositories.investigationRepository` | `repositories.dossierRepository` | Alias disponible |
| `getState().currentInvestigation` | `getState().currentDossier` | Alias disponible |
| `element.investigationId` | `element.dossierId` | **Pas d'alias** — les donnees utilisent `dossierId` |

> **Ces alias seront supprimes dans une future version majeure.** Migrez votre code vers les nouveaux noms des que possible. En particulier, tout filtrage sur `element.investigationId` retourne `undefined` — utilisez `element.dossierId`.

### Securite et permissions (v2.39.0+)

Depuis la v2.39.0, ZN implemente un systeme de securite a trois niveaux pour les plugins externes :

**Verification d'integrite** — Si un champ `integrity` est present dans le manifeste, ZN calcule le hash SHA-256 du fichier telecharge et le compare. En cas de mismatch, le plugin est refuse.

**Niveaux de confiance** — Chaque plugin est `trusted` (API complete) ou `community` (API filtree par permissions). Voir la section "Format du manifeste" pour le detail.

**Sandbox par permissions** — Les plugins `community` recoivent un objet `api` filtre. Les membres non autorises sont absents (pas `undefined`, mais absents). Testez leur presence avec `if (api.stores?.useDossierStore)`.

**Limites** — Ce n'est pas une sandbox au sens strict (isolation memoire/processus). Un plugin `community` determine peut toujours acceder aux globales du navigateur (`window.indexedDB`, `fetch`). Le systeme protege contre les erreurs involontaires et les abus opportunistes, pas contre un code deliberement malveillant. Seul l'administrateur du serveur peut placer des fichiers dans `dist/plugins/`.
- Verifiez le code des plugins avant deploiement, car ils ont un acces complet a l'API ZN et aux donnees IndexedDB

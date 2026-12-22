# ZeroNeurone Plugin Development Guide

This guide explains how to extend ZeroNeurone with plugins. The plugin system is slot-based: you register extensions into named slots, and ZN components consume them automatically.

## Principles

1. **Registry is empty by default** — ZN works identically with 0 plugins
2. **No conditional code** — ZN components iterate over slots; empty = nothing rendered
3. **No new dependencies** — Plugins use React, Zustand, Dexie, and JSZip already present in ZN
4. **Zero performance impact when empty** — Empty arrays iterated, nothing more
5. **Stable API** — A breaking change on a slot = major ZN version bump

## Quick Start

### 1. Create your plugin file

```typescript
// src/plugins/myPlugin.ts (or a separate npm package)
import { registerPlugin } from '../plugins/pluginRegistry';

export function initMyPlugin() {
  // Add a context menu entry on elements
  registerPlugin('contextMenu:element', {
    id: 'my-plugin-action',
    label: 'Analyze with MyPlugin',
    icon: 'Brain',              // Any Lucide icon name
    separator: true,            // Ignored: separators handled by ZN
    action: (context) => {
      console.log('Selected elements:', context.elementIds);
      // Your logic here
    },
    visible: (context) => context.elementIds.length > 0,
  });
}
```

### 2. Register before app mounts

In `src/main.tsx`, call your init function **before** React renders:

```typescript
import { initMyPlugin } from './plugins/myPlugin';

// 1. Register plugins
initMyPlugin();

// 2. Mount React (existing code)
ReactDOM.createRoot(document.getElementById('root')!).render(<App />);
```

### 3. Test in the browser console

You can also register plugins at runtime for quick testing:

```javascript
// Open browser DevTools console
import('/src/plugins/pluginRegistry').then(({ registerPlugin }) => {
  registerPlugin('contextMenu:element', {
    id: 'test',
    label: 'Test Plugin',
    icon: 'Star',
    separator: true,
    action: () => alert('Plugin works!'),
  });
});
```

Right-click an element to see the new menu entry.

## Available Slots

### `header:right` — Header Components

Inject React components in the dossier header toolbar (right side, before the Ko-fi link).

```typescript
import { registerPlugin } from '../plugins/pluginRegistry';

function MyHeaderButton() {
  return (
    <button
      onClick={() => console.log('clicked')}
      className="p-1 text-text-secondary hover:text-text-primary"
      title="My Plugin"
    >
      <span className="text-xs">MP</span>
    </button>
  );
}

registerPlugin('header:right', MyHeaderButton);
```

**Props received:** none

### `home:actions` — Home Page Actions

Inject React components in the home page — both in the landing footer (before the theme toggle) and in the list view toolbar. Components receive a `context` prop so they know which page they're on.

```typescript
import { registerPlugin } from '../plugins/pluginRegistry';
import type { HomeActionsProps } from '../types/plugins';

function MyHomeAction({ context }: HomeActionsProps) {
  return (
    <button
      onClick={() => console.log('clicked from', context)}
      className="inline-flex items-center gap-1.5 text-xs text-text-tertiary hover:text-text-secondary transition-colors"
    >
      {context === 'landing' ? 'Get Started' : 'My Action'}
    </button>
  );
}

registerPlugin('home:actions', MyHomeAction);
```

**Props received:** `{ context: 'landing' | 'dossiers' }`

### `home:banner` — Full-Width Banner

Inject React components at the top of the home page, above the hero (landing) or the dossier list. The component spans the full available width — ideal for announcements, alerts, or custom branding.

```typescript
import { registerPlugin } from '../plugins/pluginRegistry';

function MyBanner() {
  return (
    <div className="bg-bg-secondary border-b border-border-default px-6 py-3 text-center text-sm text-text-secondary">
      Internal instance — Do not distribute
    </div>
  );
}

registerPlugin('home:banner', MyBanner);
```

**Props received:** none

**Location:** Rendered above the main content in both home page views (landing and list). The component is outside the `max-w-4xl` container, so it spans the full width.

### `home:card` — Structured Extension Card

Register your plugin as a card in the "Extensions" section of the home page. ZN controls the rendering — you declare metadata, not JSX.

```typescript
import { registerPlugin } from '../plugins/pluginRegistry';

registerPlugin('home:card', {
  id: 'my-plugin',
  name: 'My Plugin',
  description: 'Short description of what the plugin does.',
  icon: 'Brain',                    // Lucide icon name
  version: '1.0.0',                 // Optional
  license: 'EUPL-1.2',              // Optional
  docUrl: 'https://example.com',    // Optional — Documentation link
  features: ['Analysis', 'Export'], // Optional — feature badges
  onConfigure: () => {              // Optional — settings button
    console.log('Open settings');
  },
});
```

**Interface:**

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
  icon: string;       // Lucide icon name
  onClick: () => void;
}
```

**Location:** "Extensions" section on the landing page, between the features grid and the footer. Only displayed when at least one card is registered. Rendering is handled by ZN — consistent style with existing feature tiles.

#### Home Card Actions

Cards can declare an `actions` array alongside `onConfigure`. Each action renders as a small button in the card footer.

```typescript
registerPlugin('home:card', {
  id: 'my-plugin',
  name: 'My Plugin',
  description: 'Short description of what the plugin does.',
  icon: 'Brain',
  onConfigure: () => { /* settings */ },
  actions: [
    { label: 'Cross analysis', icon: 'GitCompare', onClick: () => { /* ... */ } },
    { label: 'Export data', icon: 'Download', onClick: () => { /* ... */ } },
  ],
});
```

### `app:global` — Global Components

Inject React components at the App root level. These are always mounted, independent of the current page — ideal for global modals, overlays, or background services that must remain active across navigation.

```typescript
import { registerPlugin } from '../plugins/pluginRegistry';

function GlobalOverlay() {
  // Always mounted, use createPortal for modals
  return null; // or your overlay component
}

registerPlugin('app:global', GlobalOverlay, 'my-plugin');
```

**Props received:** none

Unlike `header:right` or `home:banner`, components in `app:global` are not tied to a specific page. They stay mounted whether the user is on the home page, inside an dossier, or anywhere else.

### `panel:right` — Side Panel Tabs

Add a custom tab to the right side panel (alongside Detail, Insights, Filters, Views, Report).

```typescript
import { registerPlugin } from '../plugins/pluginRegistry';
import type { PanelPluginProps } from '../types/plugins';

function MyPanel({ dossierId }: PanelPluginProps) {
  return (
    <div className="p-4">
      <h3 className="text-sm font-semibold mb-2">My Plugin</h3>
      <p className="text-xs text-text-secondary">
        Dossier: {dossierId}
      </p>
    </div>
  );
}

registerPlugin('panel:right', {
  id: 'my-plugin-panel',
  label: 'My Plugin',
  icon: 'Brain',          // Lucide icon name
  component: MyPanel,
});
```

**Props received:** `{ dossierId: string }`

The panel appears as a new tab in the side panel. The icon is resolved dynamically from `lucide-react`.

### `contextMenu:element` / `contextMenu:link` / `contextMenu:canvas` — Context Menu

Add entries to the right-click context menu. Three separate slots depending on what was clicked.

```typescript
interface ContextMenuExtension {
  id: string;                                    // Unique identifier
  label: string;                                 // Display label
  icon: string;                                  // Lucide icon name (PascalCase)
  separator?: boolean;                           // Ignored (compatibility), separators handled by ZN
  action: (context: MenuContext) => void | Promise<void>;        // Click handler (sync or async)
  visible?: (context: MenuContext) => boolean | Promise<boolean>; // Visibility condition
  children?: (context: MenuContext) => Promise<ContextMenuChild[]>; // Dynamic submenu
  pluginId?: string;                             // Auto-filled by registerPlugin
}

interface ContextMenuChild {
  id: string;                                    // Unique sub-item identifier
  label: string;                                 // Display label
  icon?: string;                                 // Lucide icon name (optional)
  action: () => void | Promise<void>;           // Click handler
}

interface MenuContext {
  elementIds: string[];                          // Selected element IDs
  linkIds: string[];                             // Selected link IDs
  canvasPosition?: { x: number; y: number };     // Right-click position
  hasTextAssets: boolean;                        // Has extractable text
  dossierId: string;                             // Current dossier
}
```

All three slots are active in their respective context menus:
- `contextMenu:element` — right-click on an element (or a selection)
- `contextMenu:link` — right-click on a link
- `contextMenu:canvas` — right-click on the canvas (empty or with selection)

**Example: element action visible only with single selection**

```typescript
registerPlugin('contextMenu:element', {
  id: 'enrich-osint',
  label: 'OSINT Enrichment',
  icon: 'Search',
  separator: true,
  action: async (ctx) => {
    const elementId = ctx.elementIds[0];
    // Call your enrichment API...
  },
  visible: (ctx) => ctx.elementIds.length === 1,
});
```

**Example: canvas action (right-click on empty space)**

```typescript
registerPlugin('contextMenu:canvas', {
  id: 'generate-timeline',
  label: 'Generate Timeline Report',
  icon: 'Clock',
  action: (ctx) => {
    console.log('Canvas position:', ctx.canvasPosition);
  },
});
```

**Example: dynamic submenu on a link**

```typescript
registerPlugin('contextMenu:link', {
  id: 'link-actions',
  label: 'Link Actions',
  icon: 'Workflow',
  action: () => {},  // Parent does nothing, children handle actions
  children: async (ctx) => {
    const linkId = ctx.linkIds[0];
    return [
      { id: 'tag-link', label: 'Tag Link', action: () => tagLink(linkId) },
      { id: 'export-link', label: 'Export', icon: 'Download', action: () => exportLink(linkId) },
    ];
  },
});
```

#### How entries are displayed

ZN builds the menu from your entries; there is nothing to manage on the plugin side.

- **Async `visible`**: the promise is awaited before display (entries of all plugins are resolved in parallel, once when the menu opens). A thrown error or rejection counts as `false`.
- **`children`**: supported in all three menus.
  - 0 children → clicking the entry runs `action(context)`
  - 1 child → the entry shows the child's label and runs its `action()` directly
  - 2 or more children → submenu
- **Grouping by plugin**: a plugin with a single visible entry stays at the top level; from 2 entries on, they are grouped in a submenu named after the plugin (the `name` of its `home:card`, otherwise its `pluginId`). Pick labels that make sense on their own ("Suggest a tag" rather than "Suggest").
- **`separator`**: ignored (kept for compatibility) — separators are handled by ZN.
- Plugin entries appear after the native actions, just before "Delete". The menu is keyboard-navigable (↑ ↓ → ← Enter Esc).

**Which slot?** The context menu is for actions tied to what was clicked: an element, a link, or a position on the canvas (`canvasPosition`). An action on the whole dossier (backup, changing a setting, opening a panel) belongs in `header:right` or `panel:right`, not in `contextMenu:canvas`.

### `keyboard:shortcuts` — Keyboard Shortcuts

Register additional keyboard shortcuts. Native ZN shortcuts always take priority.

```typescript
registerPlugin('keyboard:shortcuts', {
  keys: 'ctrl+shift+p',        // Format: modifier+modifier+key
  action: () => {
    console.log('My plugin shortcut triggered');
  },
  description: 'Open My Plugin',
  scope: 'global',              // 'global' or 'panel'
});
```

**Key format:** lowercase, `+` separated. Supported modifiers: `ctrl`, `shift`, `alt`.

**Convention:** Use `Ctrl+Shift+*` (3-key combos) to avoid conflicts with ZN native shortcuts (2-key combos).

### `report:toolbar` — Report Toolbar Buttons

Add buttons to the report panel toolbar (next to export buttons).

```typescript
import type { ReportToolbarPluginProps } from '../types/plugins';

function MyReportButton({ dossierId }: ReportToolbarPluginProps) {
  return (
    <button
      onClick={() => console.log('Generate AI summary for', dossierId)}
      className="p-1 text-text-secondary hover:text-accent"
      title="AI Summary"
    >
      <Brain size={14} />
    </button>
  );
}

registerPlugin('report:toolbar', MyReportButton);
```

**Props received:** `{ dossierId: string }`

### `report:sectionActions` — Report Section Actions

Add action buttons per report section (next to the delete button).

```typescript
import type { ReportSectionPluginProps } from '../types/plugins';

function MySectionAction({ sectionId, dossierId }: ReportSectionPluginProps) {
  return (
    <button
      onClick={() => console.log('Process section', sectionId)}
      className="p-0.5 text-text-secondary hover:text-accent"
      title="Process with AI"
    >
      <Sparkles size={14} />
    </button>
  );
}

registerPlugin('report:sectionActions', MySectionAction);
```

**Props received:** `{ sectionId: string, dossierId: string }`

### `export:hooks` / `import:hooks` — ZIP Lifecycle

Hook into the ZIP export/import process to save/restore your plugin's data.

```typescript
registerPlugin('export:hooks', {
  name: 'my-plugin',
  onExport: async (zip, dossierId) => {
    // Read your data from Dexie
    const myData = await db.pluginData
      .where({ pluginId: 'my-plugin', dossierId })
      .toArray();

    // Add to the ZIP
    zip.file('plugins/my-plugin.json', JSON.stringify(myData));
  },
});

registerPlugin('import:hooks', {
  name: 'my-plugin',
  onImport: async (zip, dossierId, ids) => {
    const file = zip.file('plugins/my-plugin.json');
    if (!file) return;

    const data = JSON.parse(await file.async('string'));
    // Restore your data into Dexie
    for (const row of data) {
      await db.pluginData.put({ ...row, dossierId });
    }
  },
});
```

**Box in the export window:** an export hook may declare `option: { label: () => string, checked?: boolean }`. The export window then shows a box among the ZIP options (unticked by default) and calls `onExport` only when it is ticked. Other exports (backup, copy before a deletion) always call it.

**Ids:** the import gives elements, links and files new ids. `onImport` gets their old → new correspondence as its third argument (`ids.elements`, `ids.links`, `ids.assets`, `Map`s): rewire with it the ids your data names. An id that is absent was not imported.

**Error handling:** If your hook throws, ZN catches the error, logs a warning, and continues. Your plugin failing never blocks the export/import.

### `source:scheme` — Plugin links in Source fields

Makes `[label](scheme:value)` links of a plugin's own scheme clickable in Source fields (element, link, event). Without a plugin registered for the scheme, the link stays text.

```typescript
registerPlugin('source:scheme', {
  scheme: 'mn',                                   // [PV p.3](mn:1a2b3c4d)
  resolve: (value, ctx) => annotationExists(ctx.dossierId, value), // false → greyed-out label, not clickable
  open: (value, ctx) => openReader(ctx.dossierId, value),
  // Optional: dossier file (and PDF page) the link points to, for exports
  locate: (value, ctx) => ({ assetId: annotationAsset(ctx.dossierId, value), page: 3 }),
  pluginId: 'markneurone',
});
```

- `value` is the text after `scheme:` (here `1a2b3c4d`); `ctx` is `{ dossierId }`.
- `locate` (optional, synchronous) returns `{ assetId, page? }` or `null`. The Obsidian export turns the link into a link to the file's copy in `attachments/`, at the given page for a PDF (`#page=3`). Without `locate`, or when it returns `null` or throws, the link stays its label. Used when `api.features?.sourceSchemeLocate` is true (2.89+); earlier versions ignore it.
- `resolve` runs on every render: keep it synchronous and fast.
- Scheme name: lowercase, `[a-z][a-z0-9+.-]*`. `http`, `https`, `asset`, `javascript`, `vbscript`, `data`, `file`, `blob`, `about`, `mailto` and `tel` are refused. When two plugins declare the same scheme, the first registration wins.
- In outputs (matrix, timeline, reports, ANX export), a plugin link is replaced by its label; in the Obsidian export too, unless `locate` locates it.
- An exception in `resolve` greys the link out; an exception in `open` is logged, nothing else.
- Available when `api.features?.sourceSchemes` is true.

### `datalake:rowActions` — Actions on a DataLake row

Adds a button (a menu when there are several actions) wherever ZN shows a DataLake row: the DataLake panel
(the open element, search results, the « links » list), the DataLake timeline's list, and the menu of a
DataLake point (canvas, map). Typical use: open, in the plugin that wrote the row, what it came from.

```typescript
if ((api.features?.datalake ?? 0) >= 2) api.registerPlugin('datalake:rowActions', {
  id: 'myplugin:open-source',
  label: 'Open in MyPlugin',
  icon: 'ExternalLink',                      // Lucide icon name
  // Synchronous and fast: called on every render of the row
  appliesTo: (row, { rowType }) => rowType === 'link' && row.scope?.startsWith('myplugin:') === true,
  // referentials: true,                     // offered on a reference set's rows too
  run: async (row, { dossierId, rowType, referentialId }) => {
    api.ui?.setSidePanelTab?.('myplugin');   // then select what `row` points to
  },
});
```

- `row` is the row as `api.datalake` reads it back, with its `scope` when it has one. ZN only hands it over:
  the action writes nothing by itself.
- `dossierId` is the open dossier.
- On the rows of a reference set (a DataLake shared by the dossiers, chosen in the tab bar), an action is
  offered only when it declares `referentials: true`. Without it, a plugin written before reference sets
  shows none of its actions there: it would look the row up in the dossier's DataLake, where another row may
  bear the same id. The context then carries `referentialId`, absent for the dossier's own DataLake.
  `api.datalake` stays the dossier's: a plugin reads a reference set through `referential(...)` (contract 7)
  and never writes into one; `dl.originOf(element)` returns only the copies of the dossier's DataLake
  (`copyOrigin` also tells the reference set).
- `appliesTo` is optional (without it, the action applies to every row). If it throws, the action is not
  offered; if `run` fails, ZN logs a warning.
- Permission: `datalake:read` (or `datalake:write`). Without it, the registration is ignored.
- Available when `api.features.datalake >= 2`. Test it **before** registering: an older ZN does not know the
  slot, and `registerPlugin` throws a `TypeError` there.

## Data Persistence

ZN provides a generic `pluginData` table in Dexie for plugin storage:

```typescript
interface PluginDataRow {
  pluginId: string;        // Your plugin identifier
  dossierId: string; // Associated dossier
  key: string;             // Data key
  value: any;              // Your data (any serializable value)
}
```

**Compound index:** `[pluginId+dossierId+key]` — efficient queries per plugin per dossier.

### Usage example

```typescript
import { db } from '../db/database';

// Write
await db.pluginData.put({
  pluginId: 'my-plugin',
  dossierId: 'inv-123',
  key: 'settings',
  value: { threshold: 0.5, enabled: true },
});

// Read
const row = await db.pluginData.get({
  pluginId: 'my-plugin',
  dossierId: 'inv-123',
  key: 'settings',
});
console.log(row?.value); // { threshold: 0.5, enabled: true }

// Read all keys for a plugin in an dossier
const allRows = await db.pluginData
  .where({ pluginId: 'my-plugin', dossierId: 'inv-123' })
  .toArray();

// Delete
await db.pluginData.delete(['my-plugin', 'inv-123', 'settings']);
```

### Scoped API (external plugins)

External plugins loaded via `manifest.json` receive a **scoped** API where `pluginId` is injected automatically. You don't need to pass it:

```javascript
// In register(api):
// api.pluginId is available (e.g. "my-plugin")

// Write (dossierId, key, value — no pluginId needed)
await api.pluginData.set(dossierId, 'settings', { threshold: 0.5 });

// Read
const settings = await api.pluginData.get(dossierId, 'settings');

// Delete
await api.pluginData.remove(dossierId, 'settings');
```

This prevents a plugin from reading or writing another plugin's data.

### Global data (not tied to a dossier)

For data not tied to any dossier (server credentials, preferences, license), use the global methods:

```javascript
// Write (key, value — no pluginId needed for external plugins)
await api.pluginData.setGlobal('serverUrl', 'https://...');
await api.pluginData.setGlobal('apiKey', 'xxx');

// Read
const url = await api.pluginData.getGlobal('serverUrl');

// Delete
await api.pluginData.removeGlobal('serverUrl');
```

**Note:** Global data is NOT affected by dossier deletion.

### Data shared with collaborators (ZN 2.63+)

By default, `pluginData` stays on the workstation: in a shared dossier, other members don't see it. A plugin can declare **shared** key prefixes: `set` and `remove` on those keys also go through the dossier's Y.Doc, with the same end-to-end encryption.

```javascript
if (api.features?.sharedPluginData) {
  // At registration: shared keys
  api.pluginData.shareKeys(['ann:']);

  // Change made by another member (Dexie is already updated)
  api.pluginData.onRemoteChange(({ dossierId, key, deleted }) => {
    invalidateCache(dossierId, key);
  });
}

// Every key with a prefix
const entries = await api.pluginData.list(dossierId, 'ann:<hash>:'); // [{ key, value }]
```

- JSON values only: a `Date` comes back as a string.
- Conflicts: last write wins, key by key. Prefer one key per object (`ann:<hash>:<id>`) over an array under a single key, otherwise two members writing at the same time overwrite each other.
- Don't share secrets, workstation settings or large data: everything shared is stored in the Y.Doc.
- Use `api.pluginData`: a direct write to `db.pluginData` is not shared.

### Automatic cleanup

When a dossier is deleted, ZN automatically cleans up all `pluginData` associated with that dossier. No need to handle this case in your plugin.

## Write lock (`api.writeLock`, ZN 2.84+)

A plugin can suspend every write: all dossiers, as well as creating and deleting dossiers and imports. Typical case: an audit plugin whose server stopped answering. A "Changes suspended: <reason>" bar is shown, and any write attempt is refused with that message. Permission `writeLock` (`trusted` plugins have it).

```javascript
api.writeLock.set('audit server unreachable'); // suspend
api.writeLock.clear();                          // lift this plugin's lock
api.writeLock.current();                        // reason of the current lock, or null
```

Each plugin only lifts its own lock.

## Event Bus (`api.events`)

Plugins can react to data changes through a pub/sub event bus. Callbacks are always wrapped in a try/catch — a failing plugin never crashes ZN.

```javascript
// Subscribe to an event — returns an unsubscribe function
const unsub = api.events.on('element:created', (event) => {
  console.log('New element:', event.entityId, 'in', event.dossierId);
});

// Receive everything, plugin events included (audit trail) — ZN 2.83+
const unsubAll = api.events.onAny((event) => log.push(event));

// Emit an event of the plugin — always under its `<pluginId>:` prefix — ZN 2.83+
api.events.emit('my-plugin:analysis', dossierId, { model: 'x' });

unsub();
unsubAll();
```

Each device emits the actions done on it: a change received from a collaborator emits nothing (it was emitted on their device). Deliberately not emitted: element moves, attachment order, display settings, selection, filters.

### Available events

| Event | entityId | Fired when | `meta` |
|-------|----------|------------|--------|
| `dossier:created` | — | New dossier created | |
| `dossier:updated` | — | Dossier metadata changed | `fields`; `changes` (`{ field: { from, to } }`) for retention and closure |
| `dossier:deleted` | — | Dossier deleted (emitted BEFORE deletion) | |
| `dossier:purged` | — | After deletion | `receipt`: each storage checked and what is left |
| `dossier:caseClosed` / `dossier:caseReopened` | — | Dossier closed (read-only) / reopened | |
| `dossier:opened` / `dossier:closed` | — | Dossier loaded / unloaded in the window | |
| `dossier:imported` | — | Import finished | `format`, `into` (existing dossier), `elements`, `links`, `assets`, `via` |
| `dossier:dataLakeChanged` | — | The dossier's DataLake changed in this tab (3.0+): rows loaded, written, deleted, emptied or recovered, or corrected in place (undo/redo included). Not for a referential. The date is also noted on the dossier (`lakeChangedAt`, local, never exported), for a plugin that was not listening: another tab, a closed dossier. It leaves `updatedAt` alone | `change`: `rows` or `corrected`; `at` (ms) |
| `dossier:exported` | — | Something left the app | `format`: zip, json, csv, png, svg, znzip, report-md, report-html, synthesis-*, print, query-csv, matrix-csv, matrix-xlsx, matrix-ods (2.91+), pdf (2.92+), timeline-csv, map-csv, asset, backup, clipboard-mermaid, clipboard-dot… |
| `dossier:shared` / `dossier:joined` | — | Dossier shared from this device / joined from a link | |
| `element:created` | elementId | Element created | `via: 'paste'` for a paste |
| `element:updated` | elementId | Element changed | `fields`, `bulk` for a bulk edit |
| `element:deleted` | elementId | Element deleted | |
| `element:tagAdded` / `element:tagRemoved` | elementId | Tag added / removed | `tagName` |
| `element:merged` | kept element | Merge | `mergedIds` |
| `link:created` / `link:updated` / `link:deleted` | linkId | Link created / changed / deleted | as for elements |
| `asset:created` / `asset:deleted` | assetId | File attached (to an element or a link) / erased from the dossier: `asset:deleted` fires once nothing uses it, its record already gone | `asset:deleted`: `filename`, `hash` |
| `comment:created` / `resolved` / `unresolved` / `deleted` | commentId | Comment | `targetId` |
| `tag:renamed` | — | Tag renamed across the dossier | `from`, `to`, `elements`, `links` |
| `report:updated` | — | Report edited (typing in one section is merged) | `action`, `sectionId` |
| `query:executed` | — | Query run by the user, or written by the filters when the query panel is empty (2.90+); not automatic re-runs | `text` (may contain names), `elements`, `links`, `target` (`graph` or `datalake`: the working graph or the DataLake), `complete` (DataLake: false while a scan has not read everything; the event comes again at its end) |
| `<pluginId>:<name>` | free | Event of a plugin | free |

### Event structure

```typescript
interface PluginEvent {
  type: PluginEventType | `${string}:${string}`;
  dossierId: string;
  entityId?: string;
  timestamp: number;            // Date.now()
  origin: 'local' | 'undo';     // 'undo': replayed by undo / redo
  meta?: Record<string, unknown>;
}
```

### Example: event-driven mode

```javascript
// Replace polling with a listener
api.events.on('dossier:updated', (event) => {
  markDossierDirty(event.dossierId);
  maybeScheduleBackup(event.dossierId);
});

// React to every element change
api.events.on('element:updated', (event) => {
  refreshAnalysis(event.dossierId, event.entityId);
});
```

## Services (`api.services`)

### `exportDossier(dossierId)`

Produces a complete ZIP snapshot of a dossier (same format as manual export). Calls `export:hooks` plugins.

```javascript
const blob = await api.services.exportDossier(dossierId);
// blob is a ZIP Blob ready to be uploaded or saved
```

### `importDossier(blob, options?)`

Imports a ZIP into an existing or new dossier.

```javascript
const result = await api.services.importDossier(blob, {
  targetDossierId: existingId,      // optional — if absent, creates a new dossier
  positionOffset: { x: 100, y: 0 }, // optional — offset for merge
  suffix: ' (restored)',             // optional — suffix for new dossier name
  replace: true,                     // optional — clear all existing content before importing
  askMove: async () => true,         // optional — move the dossier to NeuroneDB for its DataLake?
});

console.log(result.dossierId, result.elementsImported, result.success);
```

With `replace: true` and `targetDossierId`, the archive replaces all the dossier's content: elements, links, assets, tabs, reports, views, pluginData, DataLake and files noted as imported. The dossier shell (ID, name, metadata) is kept.

- The content is deleted only once the archive is checked: `dossier.json`, sizes, numbers of elements, links and media, DataLake manifest. An archive refused at this stage leaves the dossier untouched.
- Two refusals come later, the dossier already emptied: media too large (total size, compression ratio), and a DataLake that fails to load (warning `massFailed`).
- A DataLake archive alone is refused.
- From ZN 3.0, the dossier's DataLake is replaced with the archive's, or deleted when the archive has none. Test `api.features?.importReplacesDataLake`. Before, it was kept, with a warning.

`askMove` is used when the archive has a DataLake and the dossier is still in the former storage: an installation from v2, before the user agreed to NeuroneDB. The function answers whether to move the dossier to NeuroneDB first.
- Absent, ZN asks the question of its own import window (3.0+).
- `false`: the DataLake is left out, with the warning `massNotMoved`.

### `navigateTo(path)`

Internal react-router navigation. Available routes:
- `/` — Home page
- `/dossier/:id` — Open a dossier

```javascript
api.services.navigateTo(`/dossier/${newDossierId}`);
```

## Elements shown (`api.filterOutcome()`, ZN 2.71+)

What the views show: the elements kept by the filters panel and by the query applied on the canvas, counted as the filters and query panels count them. Read-only; test `api.features?.filterOutcome`. A `community` plugin needs the `stores:view:read` permission.

```typescript
const { total, shownIds, filterCount, queryCount } = api.filterOutcome();
if (shownIds.length < total) {
  // The views are narrowed: work on shownIds
}
```

## ZNQuery queries (`api.query`, ZN 2.88.2+)

Parses and evaluates a ZNQuery text (the query panel syntax) on the open dossier, without changing anything: not the query panel, the canvas, the query history, nor the `query:executed` event. Test `api.features?.queryEngine`. A `community` plugin needs the `stores:dossier:read` permission; without it, `api.query` is absent.

```typescript
api.query.parse('label CONTAINS "Dupont"');
// { ok: true }
api.query.parse('label CONTAINS');
// { ok: false, error: { message, position, expected? } }

const r = api.query.evaluate('tag = "suspect"', { within: candidateIds });
if ('error' in r) {
  // r.error.position: character offset in the text given
} else {
  // r.elementIds, r.linkIds: arrays of ids
}

const { fields, operators } = api.query.vocabulary();
```

- `evaluate` gives the query panel result, on the whole dossier (the panel itself narrows to the open tab).
- `within` (any iterable of ids) keeps those elements and the links between two of them. The query is evaluated on the whole dossier: `WITHIN`, `PATH`, `SHARES CONTACT`, `from.*` and `to.*` also see the elements outside `within`.
- The plugin passes text, never a tree: the internal form of queries may change.
- `vocabulary()` lists the reserved fields and the operators. Free element properties are queried by their name as well.

### Regular expressions (`evaluateAsync`, ZN 2.97+)

In ZN, a `MATCHES` condition runs in the page, and `evaluateAsync` first tries each expression off the page to refuse those that would freeze it. With NeuroneDB, `MATCHES` runs on a linear-time engine: no expression can freeze the page, none is refused for its speed. `api.features?.queryRegexGuard` is `true` and `evaluateAsync` gives the answer of `evaluate`.

```typescript
const r = await api.query.evaluateAsync(text, { within: candidateIds });
```

- **Back references** and **lookahead or lookbehind** are not supported: such a pattern, like an invalid one, is a parse error. `parse`, `evaluate` and `evaluateAsync` return `{ error }`, positioned on the pattern.
- A plugin written for ZN can keep `evaluateAsync`: it works as is.

## Dossier data (`api.storage`, NeuroneDB)

Each dossier has its own NeuroneDB base (in OPFS, encrypted with ZN's key when encryption is on).
`api.storage` reads a dossier's tables and queries the engine. **Read only**: to change a dossier, go
through ZN's actions (`api.stores`), which write the dossier's Y.Doc, the reference of the data and of its
sharing. A write straight into the base would be overwritten.

```typescript
const d = api.storage.dossier(dossierId);
const elements = await d.elements.all();        // dates as Date, as the repositories give them
const el = await d.elements.get(elementId);     // undefined if not in the dossier
const n = await d.links.count();
// Tables: elements, links, views, reports, canvasTabs, savedQueries, comments
// Methods: get(id), getMany(ids), all(), ids(), count()

const q = api.storage.queries(dossierId);
await q.neighbors(elementId, { depth: 2 });     // ids reached by following links
await q.path(fromId, toId, { maxDepth: 6 });    // shortest path (both ends included) or null
await q.search('dupont marseil');               // label or notes: every word, the last one as a word start
```

Opening the base of a closed dossier has a cost: group your reads. A second tab cannot open the base of a
dossier already open elsewhere (`BUSY` error).

`api.db` still gives the Dexie database, for the shared tables (dossiers, tag sets, icons, import
mappings), `assets` and `pluginData`. Its tables `elements`, `links`, `views`, `reports`, `canvasTabs`,
`savedQueries` and `comments` receive nothing of a dossier moved to NeuroneDB: **deprecated**, read them
through `api.storage`. The first read of each of them writes a warning to the console.
The repositories (`api.repositories`) keep their signatures; an element is found in its dossier from its id.

## A dossier's DataLake (`api.datalake`, contract 12, NeuroneDB)

The DataLake is the mass of a dossier's NeuroneDB base. It is read through queries (map, timeline, search,
DataLake canvas), never loaded whole, and copied into the graph on demand (promotion). `api.datalake` lets a
plugin write already structured rows into it (elements, and links between them), then read them back. The
API is generic: ZN knows nothing of the plugin's notions.

Test `api.features?.datalake`: it is the contract version. Each version adds:

| Contract | Adds |
|---|---|
| 1 | Writing, re-analysis, removal, first reads, promotion |
| 2 | Links' `label`, the `scope` of rows read back, the `datalake:rowActions` slot |
| 3 | Elements' `of`, links' `geo` |
| 4 | `locate` |
| 5 | Cursors of `linksBetween` and `inPeriod` |
| 6 | `get`, `contacts`, `query` |
| 7 | `referentials`, `referential`, `copyOrigin`, `show` |
| 8 | `scope`, `onScopeChange`, `linksAmong` |
| 9 | `query`'s `build` |
| 10 | `select` |
| 11 | `groupBy`, `linkEnds` |
| 12 | Links' `end` |

Without it, ZN has no DataLake, and the plugin keeps its former behaviour. Contract 2 changes two behaviours
for every plugin, whatever version it expects:
- `promote` creates one graph link per pair, direction and type, no longer one per DataLake link; its origin
  (`originProperty`) is the group's id (`<from> → <to> · <type>`), plus a row's id (see « Promotion »).
- rows read back carry their `scope`: an exact comparison of a row read back with the row written fails.

A plugin that does not call `promote` and does not compare whole rows read back works as is. For a
`community` plugin, `datalake:read` gives the reads and `datalake:write` gives everything. Without either,
`api.datalake` is absent. Types: `DataLakeAPI` in `src/types/plugin-api.d.ts`.

```typescript
const dl = api.datalake;
if ((api.features?.datalake ?? 0) >= 1 && dl) {
  const state = await dl.available(dossierId); // 'ready' | 'empty' | 'not-moved' | 'unsupported'
  if (state === 'ready' || state === 'empty') {
    const res = await dl.write(dossierId, {
      elements: rowsOfElements(),   // iterable (async or not) of batches: T[] per batch
      links: rowsOfLinks(),
      counts: { elements: 120_000, links: 2_000_000 }, // optional: progress
    }, {
      scope: 'myplugin:import-42',  // origin of this write's rows
      replaceScope: true,           // re-analysis: removes what the new write no longer has
      onExisting: 'mergeProperties',
      searchable: { links: ['properties.body'] },
      signal: abort.signal,
      onProgress: ({ phase, done, total }) => { /* index, elements, links, finishing, cleanup, done */ },
    });
    // res: { elements, links, existing, replaced, skippedLinks, duplicateIds, removed }
  }
}
```

### Writing

- **The writer's ids**, links included. Writing the same row a second time replaces it (upsert): a
  re-analysis doubles nothing. An id repeated within one write is counted (`duplicateIds`) and ignored, the
  first one kept.
- **Scope.** Every row of a write belongs to its `scope`, except `shared: true` elements, which have none (one
  identity written by several origins). The scope is a generic origin that the plugin names (prefix it with
  the plugin's id).
- **Element already there** (`onExisting`): `replace` (default), `mergeProperties` (replaced, its properties
  merged flat: the new ones win) or `keep`. A rewritten element keeps its place on the canvas, and the fields
  the analyst corrected by hand keep their correction (the written value becomes their original value). A
  link already there is always rewritten.
- **Canvas.** New elements go on a near-square grid, whatever their number, below what the canvas shows.
  `canvas: 'none'` places none of the write's rows. A `canvas: false` row is never placed (a GPS fix, read on
  the map and the timeline).
- **Links**: written after all elements. A link with an end missing from the DataLake is counted
  (`skippedLinks`), except with `missingEnds: 'create'`, which creates the end with its id as label. `at`
  (whole ms) dates the link on the timeline. Beyond JavaScript's dates, the link is undated.
- **A link's label** (contract 2): `label`, a short text chosen by the writer (for example
  `Channel · received · "See you at 6?"`). ZN shows it in place of the type: the panel's « links » list, the
  DataLake timeline, a link copied into the graph. It enters the links' text index as soon as a writer
  declares one. Write it only if `api.features.datalake >= 2`. A row without `label` reads as in contract 1.
- **A device's position** (contract 3): `of` on an element row, the id of the element it is a position of (a
  GPS fix and its device). **A link's place** (contract 3): `geo` on a link row, the position recorded with it
  (never an estimate). The DataLake's link queries use them: `type = "link" AND geo NEAR 48.85,2.35 500m 10min`
  finds the links placed within the radius, and those with no place one end of which has a position (`of`)
  within the radius, within the margin (10 min by default). Write them only if `api.features.datalake >= 3`.
- **A link's end** (contract 12): `end` on a dated link row (`at` an instant), in ms, when it lasted (a stay,
  a passage on a cell). Ignored before `at`, or on a day alone. Read back with the row. The DataLake panel shows
  it, and opens the other end over the period from `at` to `end`. Write it only if `api.features.datalake >= 12`.
- **Show in the DataLake's views** (contract 4, read): `locate(dossierId, target)` with `{ element: id }`,
  `{ link: id }` or `{ point: { lat, lng } }`. When the DataLake is the open dossier's view shown, ZN brings
  the view onto the element and rings it (for a link, its first end, the link unfolded in the DataLake panel
  when it is opened), or centres the map on the place, without changing the side panel (yours stays open), and
  returns `true`. Otherwise it returns `false` and does nothing: show it your own way.
- **Search**: the elements' label is always searched. `searchable` adds `properties.<name>` paths to the
  elements' or the links' text index. Links have no text index until a writer asks for one; from then on it
  reads their `label` too. A new path rebuilds the dossier's link index on the next write (`index` phase of
  the progress).
- **Cancelling**: `signal` is read between two batches, and the write rejects with an `AbortError`. In an
  empty DataLake, the write is a bulk load: cancelled, it leaves nothing. Otherwise, the batches already
  written stay.
- **Refusal**: a `not-moved` dossier (still in the former storage: that of an earlier installation, and any
  dossier, even new, until the user has accepted the new storage) is refused. ZN offers the move, a plugin
  never forces it. A closed dossier is refused too.

### Re-analysis and removal

```typescript
await dl.write(dossierId, input, { scope, replaceScope: true, onExisting: 'mergeProperties' });
await dl.remove(dossierId, { scope, pruneOrphans: true });
```

- `replaceScope`: after the write, the scope's rows the write did not rewrite are removed. Without `scope`, it
  does nothing.
- `remove` removes the scope's rows. With `pruneOrphans: true`, it also removes the `shared` elements that no
  link touches any more.
- A removed element takes the links touching it, whatever their scope: a link never names a missing element.

### Reads

| Read | Returns |
|---|---|
| `count(dossierId, { scope?, kind? })` | Elements and links of a scope. `kind` filters the elements. |
| `linksBetween(dossierId, a, b, { period?, limit, types?, after? })` | The `limit` oldest links between `a` and `b`, both directions, by date then id, with `truncated`. Without a period, the undated come after. Loops are excluded. Contract 5: `next` (`{ at, id }`) to pass back as `after` for the next page; no link is skipped, even when many share a millisecond (a source dated to the second). |
| `histogram(dossierId, id, buckets, period?)` | An element's dated links per equal bucket, both directions together. `null` when there are none. |
| `inPeriod(dossierId, 'elements' \| 'links', [t0, t1], { limit, after? })` | Dated rows of the period, with `truncated`. Contract 5: the oldest first, by date then id, and `next` to pass back as `after`; before, a truncated page was an unordered sample. The first call on a DataLake builds its date index (one read of the whole mass, about 6 s for a million rows, once), reads being served meanwhile. |
| `inArea(dossierId, bbox, { limit, period?, kind? })` | Elements of the area (degrees). `truncated` means there may be others. |
| `search(dossierId, text, { limit?, after?, in? })` | Text search, the most relevant first, by pages (`next` to pass back as `after`). |
| `get(dossierId, ids, { in? })` | Contract 6: the rows of these ids, elements or links (`in: 'links'`), in the order of `ids`; `null` for a missing id. |
| `contacts(dossierId, id, { limit, period? })` | Contract 6: the elements linked to `id` (links of the period only), the most links first then by id, as the DataLake panel lists them. For each: `count`, `first`, `last` (ms), then `out` (links leaving `id`) and `in` (links arriving). `total`: their number. A loop makes the element its own contact. |
| `query(dossierId, text, { limit?, after?, build? })` | Contract 6: a ZNQuery query on the DataLake, as the Query panel aimed at the DataLake runs it (elements; links with `type = "link"`; WITHIN, PATH, SHARES CONTACT; INSIDE). Contract 9: `build`. See below. |
| `groupBy(dossierId, field, { query?, order?, limit? })` | Contract 11: the elements per value of a field. See « Counts per value ». |
| `linkEnds(dossierId, { end, type?, order?, limit? })` | Contract 11: the links per element at one end. See « Counts per value ». |
| `onChange(dossierId, cb)` | Called after each change of the DataLake (write, removal, ZN import). Returns the unsubscribe function. |

Rows come back as the plugin wrote them, with their `scope` (contract 2; absent on a shared row or one
imported by ZN), without what ZN keeps for itself (place on the canvas). A read never creates a dossier's base:
without a base, it returns an empty result.

`query` answers only with the indexes the DataLake already has, and never reads the whole mass. With
`build: true` (contract 9), it first builds the indexes it lacks, as the Query panel does: each reads the
DataLake once, and no existing index is dropped. Without `build`, it builds none. It touches neither the Query
panel nor `query:executed`. Its answer says which of these outcomes applies (`status`):

| `status` | Meaning |
|---|---|
| `done` | A page of rows (`rows`, `limit` rows: 100 by default, 1000 at most), `total` (all counted), `next` to pass back as `after`. `kind`: `elements`, or `links` for a link query (by date; `partial`: without place, end or period, the most recent only). |
| `invalid` | The text is not ZNQuery: `message` (in English) and `position`. |
| `refused` | Conditions meaningless on the DataLake (`refused`: `field`, `reason`), a graph predicate reaching too many elements (`reached`), or a link query that would read too many (`linksOver`: narrow the period or the place). |
| `needsIndex` | Indexes are missing (`missing`: `kind`, `path`). Without `build`, the analyst runs the query from the Query panel, which builds them; then `query` answers it. With `build`, this outcome does not occur. |
| `scanOnly`, `noIndex` | Only a scan of the whole mass answers it (the Query panel's button). |

```typescript
if ((api.features?.datalake ?? 0) >= 6 && dl?.query) {
  const build = (api.features?.datalake ?? 0) >= 9;         // missing indexes built
  const r = await dl.query(dossierId, 'city = "Lyon" AND status = "active"', { limit: 50, build });
  if (r.status === 'done') show(r.rows, r.total);         // r.next: next page
  else if (r.status === 'needsIndex') suggestQueryPanel(); // contracts 6 to 8: for the analyst to run
}
```

### Counts per value (contract 11)

`groupBy` and `linkEnds` count rows per value through the indexes, without reading the rows. The index needed
is built first when missing, as with `query` and `build`, and no index is dropped.

- `groupBy(dossierId, field, { query?, order?, limit? })`: the elements per value of `field`. The field is
  named as in a query: `tag`, `label`, `source`, or a property (the case of its name does not matter). With
  `query` (ZNQuery on elements), only the elements found are counted.
- `linkEnds(dossierId, { end, type?, order?, limit? })`: the links per element at their end `end` (`'from'`
  or `'to'`), with the element's label. With `type` (written exactly), only the links of that type count. An
  element with no link at that end is in no group.

The largest groups come first (`order: 'asc'`: the smallest), ties in the order of their value. `limit`: 20
groups by default, 1000 at most. Answer:

| `status` | Meaning |
|---|---|
| `done` | `groups` (`{ value, count }` for `groupBy`, `{ id, label, count }` for `linkEnds`), `distinct` (values counted), `total` (rows counted, all groups). `tied`: the groups tied with the first among those read; `tiesMore`: there may be more past them. |
| `tooMany` | More than 200,000 distinct values (an identifier field): no group. `distinct`: those counted before stopping. |
| `links` | `groupBy` only: the `query` is on links; `groupBy` counts elements. |
| `invalid`, `refused`, `scanOnly`, `noIndex` | `groupBy` only: the `query` does not answer it, as with `query`. |

```typescript
if ((api.features?.datalake ?? 0) >= 11 && dl?.groupBy && dl.linkEnds) {
  const cities = await dl.groupBy(dossierId, 'city', { query: 'status = "active"', limit: 10 });
  if (cities.status === 'done') cities.groups.forEach((g) => console.log(g.value, g.count));
  const callers = await dl.linkEnds(dossierId, { end: 'from', type: 'call', limit: 10 });
}
```

### Reference sets (contract 7)

A reference set is a DataLake shared by the dossiers. A dossier is attached to one as soon as one of its rows
is copied into its graph. `referentials(dossierId)` returns the reference sets attached to the dossier, by
name, with their size (`{ id, name, elements, links }`). `referential(dossierId, id)` returns their reads: the
same as those of the dossier's DataLake (`count`, `linksBetween`, `histogram`, `inPeriod`, `inArea`, `search`,
`get`, `contacts`, `query`, and depending on the contract `linksAmong`, `groupBy`, `linkEnds`), without the
dossier as first argument. Each read is refused (`DataLakeReferentialError`) when the dossier is no longer
attached to the reference set. Reading a reference set does not attach it, and nothing is written into it
through the API. `copyOrigin(element)` tells where a graph copy comes from: `{ id, referential }`,
`referential` being `null` for the dossier's DataLake; `null` when it is no copy. Row ids are unique only
within one base: the same id in the dossier's DataLake and in a reference set names two rows.
`show(dossierId, { element, referential? })` shows an element row in the views of its DataLake (the
dossier's, or an attached reference set): the view switches to that DataLake if another one (or the graph) is
shown, the row is brought on screen and ringed, ready in the DataLake panel; the side panel stays as it is.
In the open dossier only; `false`, nothing done, when the row is missing or the reference set not attached.
Unlike `locate`, which acts only when the dossier's DataLake is already shown.

```typescript
if ((api.features?.datalake ?? 0) >= 7 && dl?.referentials && dl.referential) {
  for (const ref of await dl.referentials(dossierId)) {
    const { hits } = await dl.referential(dossierId, ref.id).search('Lyon', { limit: 10 });
  }
}
```

### Rows to work on (contract 8)

`scope(dossierId, { limit })` returns the rows to work on in the DataLake shown in the open dossier (its own,
or an attached reference set): `{ referential, source, ids, total }`. `source` is:
- `picked`: the rows the analyst picked (Ctrl+click, rectangle);
- `shown`: those its views put forward (a query's answer, the temporal window);
- `all`: the whole DataLake, when it holds `limit` elements at most;
- `none`: more than that, nothing picked nor put forward (`ids` empty, `total` = its elements).

`ids` holds `limit` at most (20,000 at most), `total` gives their real number. `null` when no DataLake is
shown. `source: 'none'` without rows carries a `reason`: `reading` while what its views put forward is being
read, `unattached` when the reference set shown is not attached to the dossier (none of its rows is given
then). `onScopeChange(dossierId, cb)` warns when the scope may have changed (picking, query, window, DataLake
shown, rows written); the changes of one tick call `cb` once. `linksAmong(dossierId, ids, { limit })` (and
`referential(...).linksAmong(ids, { limit })`) returns the links between these elements, both ends among
them, `limit` at most, with `truncated`; 5,000 elements at most. The ticks of the matrix and the timeline are
not part of the scope.

```typescript
if ((api.features?.datalake ?? 0) >= 8 && dl?.scope) {
  const s = await dl.scope(dossierId, { limit: 2000 });
  if (s && s.ids.length > 0) {
    const reads = s.referential === null ? null : dl.referential(dossierId, s.referential);
    const rows = await (reads ? reads.get(s.ids) : dl.get(dossierId, s.ids));
    const { links } = await (reads ? reads.linksAmong!(s.ids, { limit: 10000 }) : dl.linksAmong!(dossierId, s.ids, { limit: 10000 }));
  }
}
```

### Selection in the views (contract 10)

`select(dossierId, { referential?, ids?, query? })` selects rows in a DataLake of the open dossier (its own,
or a reference set attached or shown): those of `ids` and those `query` (ZNQuery) finds. Call it from an
analyst's action (a click), never on its own. Answer:
- `picked` (`count`): 500 rows at most become the DataLake's selection, and the view switches to it;
- `query` (`total`, its rows when known): past 500, or for a link query, the query opens in the Query panel,
  aimed at that DataLake;
- `invalid` (`message`): the text is not ZNQuery;
- `refused`: dossier not open, reference set neither attached nor shown, or nothing to select.

```typescript
if ((api.features?.datalake ?? 0) >= 10 && dl?.select) {
  button.onclick = async () => {
    const r = await dl.select(dossierId, { query: 'city = "Lyon"' });
    if (r.status === 'refused') api.toast.warning('Nothing to select');
  };
}
```

### Promotion to the graph

`dl.promote(dossierId, originId, contactIds?, { at? })` copies rows into the graph of the **open dossier**,
as the DataLake panel does:
- the origin is placed at `at`, or at the centre of the canvas;
- the contacts are placed around it;
- the DataLake's links between copied rows follow (contract 2): **one graph link per pair, direction and
  type**, labelled « label or type (N) », dated from the first to the last date. Its notes give one line per
  DataLake link (`date · label`, 200 at most, then `… +N`); its properties stay in the DataLake, unless it is
  alone. Its origin (`originProperty`) is the group's id (`<from> → <to> · <type>`): a second addition updates
  this link (count in the `DataLake N` property, period, and label and notes as long as the analyst has not
  changed them) instead of creating another, only when the DataLake has more or fewer; this update is a
  second undo step. At most 10,000 graph links, the oldest first. In contract 1, each DataLake link became a
  graph link.

A row already copied is reused, and the whole fits in one undo step. A copied element carries its row's id in
the `dl.originProperty` property (`'DataLake'`): `dl.originOf(element)` returns it.

### Actions on a row

The `datalake:rowActions` slot (contract 2) adds actions to the DataLake rows shown in ZN: see
« `datalake:rowActions` — Actions on a DataLake row » above.

Not measured to date:
- the cost of the links' text index on millions of rows;
- batched writing (`putMany`) into an already filled DataLake;
- `pruneOrphans` on tens of thousands of shared elements.

## Presence (`api.collab`, ZN 2.90+)

Who is in the shared dossier, read-only: nothing is written to the dossier nor sent to collaborators. Test `api.features?.presence`. A `community` plugin needs the `collab:read` permission (collaborators' names); without it, `api.collab` is absent.

```typescript
api.collab.isShared();        // the open dossier is shared
api.collab.getLocalUser();    // { userId, name, color }: the user of this browser
api.collab.getRemoteUsers();  // [{ userId, name, color, lastSeen, selection, viewMode }]
api.collab.getPresence();     // { shared, localUser, remoteUsers }

const off = api.collab.onPresenceChange(({ shared, localUser, remoteUsers }) => {
  // sharing on or off, a user joining or leaving, a name, color, selection or view changing
});
off(); // on unmount
```

- `getRemoteUsers()` is empty when the dossier is not shared. A user open in several tabs counts once (the most recent entry).
- A user with no sign of life for 20 s leaves the list. `lastSeen` (ms since epoch) is when the last heartbeat arrived.
- `onPresenceChange` is not called for a cursor move nor a mere heartbeat. An exception thrown by the callback is logged and does not stop the others.
- `userId` belongs to the browser (generated on first launch), not to an account: the same collaborator on another computer, or after clearing their browser, has another `userId`. The name also comes from the browser, often drawn at random by ZN ("Brave Wolf") until the user changes it. To match a collaborator with a record (directory, team), have the user confirm the match rather than relying on `userId` or the name.

## Services between plugins (`api.pluginServices`, ZN 2.64+)

A plugin can offer a service to the other plugins, and use another plugin's service when it is there. ZN only keeps the registry: it never calls a service itself. Test `api.features?.pluginServices` before relying on it. A `community` plugin needs the `pluginServices` permission.

```javascript
// Provider: the name starts with the plugin id
const handle = api.pluginServices.provide('mark-neurone:anchors', {
  version: 1,
  anchorPassage: async (req) => { /* ... */ },
});
handle.changed();  // what the service offers changed (license...): consumers are notified
handle.revoke();   // withdraws the service

// Consumer: the service, or undefined when it is missing or its plugin is disabled
const anchors = api.pluginServices.get('mark-neurone:anchors');
if (anchors && anchors.version >= 1) {
  try {
    await anchors.anchorPassage({ /* ... */ });
  } catch (err) {
    console.warn('service unavailable', err);  // fall back to the behavior without the service
  }
}

// In a React component: re-renders when a service appears, disappears or changes
const extraction = api.pluginServices.use('oneneurone:extraction');
```

- A service name starts with the id of the plugin that provides it (`<pluginId>:name`). The first plugin to provide a name keeps it.
- A service is an object with a numeric `version` field. The consumer checks the version it knows and calls the service in a `try/catch`.
- The service of a disabled plugin is not returned. `subscribe(cb)` and `getVersion()` follow changes outside React.

## Toast / Notifications (`api.toast`)

Simplified API for user notifications. Preferred over direct UI store access.

```javascript
api.toast.success('Backup completed');
api.toast.error('Connection failed', { duration: 0 });  // persistent
api.toast.warning('Low disk space');
api.toast.info('Syncing...');

// Dismiss a toast by ID
const id = api.toast.info('Processing...', { duration: 0 });
// ... later
api.toast.dismiss(id);
```

**Default durations:** `error` = 0 (persistent), others = 3000ms.

## Version and features (`api.version`, `api.features`)

`api.version` is the ZeroNeurone version (semver). To know whether a feature exists, test `api.features` instead:

```javascript
if (api.features?.sourceLinks) {
  // ZN renders Markdown links in Source fields
}
```

### Links in Source fields (`features.sourceLinks`)

The Source field of an element, a link or an event stays a string. ZN renders as clickable links the Markdown links whose target is allowed:

| Target | On click |
|---|---|
| `https://…`, `http://…` | Opens a new tab (a bare URL in the text is a link too) |
| `asset:<hash>` | Opens the preview of the dossier document whose SHA-256 starts with `<hash>` (full hash or at least 8 hex digits) |

```text
[Exhibit 12](asset:3fa1c2d9)
[Article](https://example.com/a)
```

**One source per line**: the separator is the line break (`\n`), element merges included. A `;` has no special role. Any other target stays text. An `asset:` missing from the dossier is shown greyed out, without a link. The hash is stable across export/import, unlike ids. Write `\]` for a `]` in the label.

## At-Rest Encryption

If ZeroNeurone has at-rest encryption enabled, plugins that store their own sensitive data in a Dexie database can participate in the same encryption. The DEK (Data Encryption Key) is never handed to them raw — the API exposes an opaque middleware to apply to their Dexie instance.

### Available API

The `api.encryption` object (available in external plugins via `register(api)`) provides:

| Method | Description |
|--------|-------------|
| `applyToDatabase(dexieInstance, tables)` | Applies the ZN encryption middleware to an external Dexie instance. No-op if encryption is inactive or session is locked. |
| `onReady(cb)` | Callback fired when the DEK is available (after unlock or startup without encryption). Called immediately if already ready. Returns an unlisten function. |
| `onLock(cb)` | Callback fired when the session is locked (DEK erased). Returns an unlisten function. |
| `isEnabled()` | `true` if encryption is enabled in ZeroNeurone. |
| `onBeforeDisable(cb)` | Callback called (and awaited) just before ZN disables encryption and reloads the page. Lets the plugin decrypt its data before restart. |

### Recommended Lifecycle

```javascript
export function register(api) {
  const { db: myDb } = initMyPluginDb();
  const ENCRYPTED_TABLES = ['conversations', 'results'];
  let middlewareInstalled = false;

  // 1. Apply middleware when DEK is available
  const unlistenReady = api.encryption.onReady(() => {
    if (middlewareInstalled) return;
    api.encryption.applyToDatabase(myDb, ENCRYPTED_TABLES);
    middlewareInstalled = true;
    // Migrate existing unencrypted data (idempotent)
    migrateExistingData(myDb, ENCRYPTED_TABLES);
  });

  // 2. Close DB when session is locked (data inaccessible)
  const unlistenLock = api.encryption.onLock(() => {
    myDb.close();
    middlewareInstalled = false;
  });

  // 3. Decrypt data when ZN disables encryption
  const unlistenDisable = api.encryption.onBeforeDisable(async (decryptRecord) => {
    for (const tableName of ENCRYPTED_TABLES) {
      const records = await myDb[tableName].toArray();
      const plainRecords = records.map(decryptRecord);
      await writeViaRawIDB(myDb.name, tableName, plainRecords);
    }
  });

  // Cleanup if plugin is unregistered
  return () => {
    unlistenReady();
    unlistenLock();
    unlistenDisable();
  };
}
```

### Migration Idempotence

The ZN encryption middleware detects already-encrypted fields (prefix `__zn_enc__:`) and skips them. It is safe to call `bulkPut` on partially encrypted data — for example when first enabling encryption on pre-existing data.

### Data Stored via `api.pluginData`

If your plugin stores data in `api.pluginData` (ZN's generic table), it is automatically encrypted by the ZN middleware — no action needed. Only Dexie databases **managed by the plugin itself** require explicit integration.

For the full cryptographic architecture, see [encryption-en.md](encryption-en.md).

## Internationalization (i18n)

Plugins manage their own translations. Use `i18next.addResourceBundle()` in your init function:

```typescript
import i18n from 'i18next';

export function initMyPlugin() {
  // Add translations
  i18n.addResourceBundle('en', 'myPlugin', {
    menuLabel: 'Analyze with MyPlugin',
    panelTitle: 'MyPlugin Results',
  });
  i18n.addResourceBundle('fr', 'myPlugin', {
    menuLabel: 'Analyser avec MyPlugin',
    panelTitle: 'Resultats MyPlugin',
  });

  // Register plugin extensions...
}
```

Then use `useTranslation('myPlugin')` in your components.

## Design Guidelines

Follow ZN design rules strictly:

- No emojis in UI
- No rounded-xl/2xl (use `rounded` only)
- No shadow-lg/xl (except modals)
- No gradients or decorative animations
- Monochrome icons (Lucide React, 16px default, 14px in toolbars)
- Dense information display
- One blue primary button max per screen
- System font stack only

See [design-guidelines-v1.md](design-guidelines-v1.md) for full specifications.

### Tailwind classes in a compiled plugin

ZN's stylesheet only holds the Tailwind classes found in ZN's sources. A class used only by a plugin (`max-w-[80%]`, `whitespace-pre-line`, `ml-8`...) does not exist once the compiled plugin runs in ZN, although it shows in dev, where the server scans the plugin's sources. The plugin therefore ships its own utilities:

```css
/* src/plugin-utilities.css: utilities of the plugin's sources, with ZN's theme */
@reference "../../zeroneurone/src/index.css";
@import "tailwindcss/utilities.css" layer(utilities.plugin) source(none);
@source "./";
```

```typescript
// vite.config.plugin.ts
import tailwindcss from '@tailwindcss/vite';
// plugins: [react(), tailwindcss()],

// src/plugin-external.ts: injected once, at registration
import utilitiesCss from './plugin-utilities.css?inline';
function injectUtilities() {
  if (document.getElementById('my-plugin-utilities')) return;
  const style = document.createElement('style');
  style.id = 'my-plugin-utilities';
  style.textContent = utilitiesCss;
  document.head.appendChild(style);
}
```

`@reference` gives access to ZN's theme without emitting it: the classes use ZN's CSS variables (colors, dark mode). Neither preflight nor theme values are shipped. Without Vite's types, declare the module: `declare module '*.css?inline' { const css: string; export default css; }`.

The `utilities.plugin` sub-layer is required: in `layer(utilities)`, the plugin's sheet, injected after ZN's, would put its classes ahead of ZN's (a plugin `.hidden` would hide ZN's header `hidden lg:flex`). In a sub-layer, ZN's classes always win, and those only the plugin uses still apply.

## Error Handling

ZN wraps all plugin interactions in try/catch. However, you should still handle errors gracefully:

| Scenario | ZN behavior |
|----------|-------------|
| `action()` throws | Error caught, logged, app continues |
| `visible()` throws | Treated as `false`, no crash |
| `onExport()` throws | Warning logged, export continues |
| `onImport()` throws | Warning logged, import continues |
| Invalid icon name | No icon rendered, no crash |
| Same `id` registered twice | Both displayed (your responsibility to avoid) |
| Plugin registered after React mount | `usePlugins` triggers re-render via `useSyncExternalStore` |

## API Reference

### `registerPlugin(slot, extension, pluginId?)`

Register a single extension into a slot. The optional `pluginId` parameter links this extension to a plugin registered in `home:card`, enabling the disable/enable feature.

```typescript
function registerPlugin<K extends keyof PluginSlots>(
  slot: K,
  extension: PluginSlots[K][number],
  pluginId?: string
): void;
```

### `registerPlugins(slot, extensions)`

Register multiple extensions at once.

```typescript
function registerPlugins<K extends keyof PluginSlots>(
  slot: K,
  extensions: PluginSlots[K][number][]
): void;
```

### `unregisterPlugin(slot, predicate)`

Remove the first extension matching the predicate from a slot. Useful for dynamic plugins that need to clean up.

```typescript
function unregisterPlugin<K extends keyof PluginSlots>(
  slot: K,
  predicate: (ext: PluginSlots[K][number]) => boolean
): void;
```

**Example:**

```typescript
// Remove a panel plugin by id
unregisterPlugin('panel:right', (p) => p.id === 'my-plugin-panel');
```

### `getPlugins(slot)`

Get all extensions for a slot (returns readonly array). Use this outside React components.

```typescript
function getPlugins<K extends keyof PluginSlots>(
  slot: K
): Readonly<PluginSlots[K]>;
```

### `clearAllPlugins()`

Remove all registered extensions (useful for testing).

```typescript
function clearAllPlugins(): void;
```

### `usePlugins(slot)`

React hook for reactive slot consumption. Re-renders when the slot changes.

```typescript
function usePlugins<K extends keyof PluginSlots>(
  slot: K
): Readonly<PluginSlots[K]>;
```

## Complete Plugin Example

Here's a full plugin that adds an OSINT enrichment feature:

```typescript
// src/plugins/osintPlugin.ts
import { registerPlugin, registerPlugins } from '../plugins/pluginRegistry';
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

// ─── Components ──────────────────────────────────────────────

function OsintPanel({ dossierId }: PanelPluginProps) {
  // Your panel UI here
  return <div className="p-4 text-sm">OSINT results for {dossierId}</div>;
}

// ─── Init ────────────────────────────────────────────────────

export function initOsintPlugin() {
  // i18n
  for (const [lang, bundle] of Object.entries(translations)) {
    i18n.addResourceBundle(lang, 'osint', bundle);
  }

  // Context menu: enrich selected element
  registerPlugin('contextMenu:element', {
    id: 'osint-enrich',
    label: 'OSINT Enrichment',
    icon: 'Search',
    separator: true,
    action: async (ctx) => {
      const elementId = ctx.elementIds[0];
      // Call OSINT API, store results in pluginData...
      await db.pluginData.put({
        pluginId: 'osint',
        dossierId: ctx.dossierId,
        key: `result-${elementId}`,
        value: { /* enrichment data */ },
      });
    },
    visible: (ctx) => ctx.elementIds.length === 1,
  });

  // Side panel tab
  registerPlugin('panel:right', {
    id: 'osint-panel',
    label: 'OSINT',
    icon: 'Search',
    component: OsintPanel,
  });

  // Keyboard shortcut
  registerPlugin('keyboard:shortcuts', {
    keys: 'ctrl+shift+o',
    action: () => {
      // Toggle OSINT panel visibility
    },
    description: 'Open OSINT panel',
    scope: 'global',
  });

  // Export/import hooks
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

## File Structure

```
src/
├── plugins/
│   ├── pluginRegistry.ts    # Registry + API
│   ├── usePlugins.ts        # React hook
│   └── myPlugin.ts          # Your plugin(s)
├── types/
│   └── plugins.ts           # Plugin type definitions
└── main.tsx                 # Plugin init before React mount
```

## Plugin Disable/Enable

Users can disable plugins from the home page "Extensions" section. When disabled, a plugin's contributions to ALL slots are filtered out.

### How It Works

For the disable to work across all slots, ZN must know which extensions belong to which plugin. Three mechanisms, in priority order:

**1. Third argument to `registerPlugin`** (required for `ComponentType` slots):

```typescript
const PLUGIN_ID = 'my-plugin';

registerPlugin('home:card', { id: PLUGIN_ID, ... });
registerPlugin('home:actions', MyActionComponent, PLUGIN_ID);
registerPlugin('home:banner', MyBannerComponent, PLUGIN_ID);
registerPlugin('header:right', MyHeaderButton, PLUGIN_ID);
registerPlugin('app:global', MyGlobalOverlay, PLUGIN_ID);
registerPlugin('report:toolbar', MyToolbar, PLUGIN_ID);
```

**2. `pluginId` field on extension objects**:

```typescript
registerPlugin('contextMenu:element', {
  id: 'my-action',
  label: 'Analyze',
  icon: 'Brain',
  pluginId: 'my-plugin',  // ← links to home:card id
  action: (ctx) => { ... },
});

registerPlugin('panel:right', {
  id: 'my-panel',
  label: 'My Panel',
  icon: 'Brain',
  pluginId: 'my-plugin',  // ← links to home:card id
  component: MyPanelComponent,
});
```

**3. Automatic for `home:card`**: The `id` field of `HomeCardRegistration` is the canonical plugin ID. No extra configuration needed.

### Best Practice

Use a shared constant for your plugin ID:

```typescript
export const PLUGIN_ID = 'my-plugin';

// All registrations reference the same ID
registerPlugin('home:card', { id: PLUGIN_ID, name: '...', ... });
registerPlugin('header:right', MyHeaderButton, PLUGIN_ID);
registerPlugin('contextMenu:element', { ..., pluginId: PLUGIN_ID });
registerPlugin('keyboard:shortcuts', { ..., pluginId: PLUGIN_ID });
registerPlugin('export:hooks', { ..., pluginId: PLUGIN_ID });
```

### API

```typescript
import { isPluginDisabled } from '../plugins/pluginRegistry';

// Check if your plugin is disabled (useful for conditional logic)
if (isPluginDisabled('my-plugin')) return;
```

## Slots Reference Table

| Slot | Type | Props/Interface | Location |
|------|------|-----------------|----------|
| `header:right` | `ComponentType` | none | Dossier header toolbar |
| `home:actions` | `ComponentType<HomeActionsProps>` | `{ context: 'landing' \| 'dossiers' }` | Home page (landing footer + list toolbar) |
| `home:banner` | `ComponentType` | none | Home page (full-width, above hero/list) |
| `home:card` | `HomeCardRegistration` | structured metadata | Landing "Extensions" section |
| `app:global` | `ComponentType` | none | Always mounted at app root, independent of page |
| `panel:right` | `PanelPluginRegistration` | `{ dossierId }` | Side panel tabs |
| `contextMenu:element` | `ContextMenuExtension` | `MenuContext` | Element right-click |
| `contextMenu:link` | `ContextMenuExtension` | `MenuContext` | Link right-click |
| `contextMenu:canvas` | `ContextMenuExtension` | `MenuContext` | Canvas right-click |
| `report:toolbar` | `ComponentType<ReportToolbarPluginProps>` | `{ dossierId }` | Report panel toolbar |
| `report:sectionActions` | `ComponentType<ReportSectionPluginProps>` | `{ sectionId, dossierId }` | Report section header |
| `keyboard:shortcuts` | `KeyboardShortcut` | — | Global keydown handler |
| `export:hooks` | `ExportHook` | `(zip, dossierId)` | ZIP export |
| `import:hooks` | `ImportHook` | `(zip, dossierId)` | ZIP import |
| `source:scheme` | `SourceSchemeExtension` | `(value, { dossierId })` | Source fields (`scheme:` links) |
| `datalake:rowActions` | `DataLakeRowAction` | `(row, { dossierId, rowType, referentialId? })` | DataLake rows: panel, timeline, point menu (`datalake:read`) |
| `synthesis:parts` | `SynthesisPartExtension` | `build({ dossierId, elementIds, wholeDossier, language })` | Synthesis parts (`slots:exportImport`, `features.synthesisParts`) |

### Synthesis parts (`synthesis:parts`)

A plugin adds its own parts to "Generate a synthesis": they are listed with ZN's, and the user includes and orders them.
`build` receives the scope (elements covered, whole dossier or not) and returns plain text blocks (`heading`,
`paragraph`, `list`, `table` with `columns` and `rows`), which ZN escapes and lays out in HTML, Markdown, Word and JSON.
`null` or no block: the part is left out. An error in `build` leaves the part out without stopping the synthesis.

```js
if (api.features?.synthesisParts) api.registerPlugin('synthesis:parts', {
  id: 'sources',
  label: 'Sources',
  build: async ({ dossierId, elementIds }) => [
    { type: 'table', columns: ['File', 'SHA-256'], rows: [['extraction.zip', 'ab12…']] },
  ],
}, PLUGIN_ID);
```

## External Plugins (Local Loading)

External plugins are standalone JavaScript files placed in the `plugins/` folder alongside the app. They are loaded dynamically at startup — no recompilation needed. No internet access, no download — the admin controls what gets deployed.

### How It Works

1. On startup, ZN fetches `/plugins/manifest.json`
2. For each plugin entry, ZN dynamically imports the JS file
3. Each plugin's `register(api)` function is called with the ZN plugin API
4. React mounts after all plugins are loaded — `usePlugins()` returns correct data from the first render

If `manifest.json` is missing or empty, the app boots normally with zero overhead.

### Manifest Format

Since v2.39.0, ZN supports **manifest v2** with trust levels and permissions. Manifest v1 (without `manifestVersion`) remains fully compatible — all plugins receive the complete API.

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

| Field | Required | Description |
|-------|----------|-------------|
| `manifestVersion` | No | `"2"` to enable trust levels. Absent = v1 (backward compatible). |
| `id` | Yes | Unique plugin identifier |
| `file` | Yes | JS filename relative to `/plugins/` |
| `name` | No | Display name (used in auto-generated home card) |
| `description` | No | Short description |
| `integrity` | No | SHA-256 hex hash of the JS file. If set, ZN verifies the file content before execution. |
| `trust` | No | `"trusted"` (full API) or `"community"` (filtered API). Absent = `"community"`. |
| `permissions` | No | Requested permissions (only relevant for `community`). Absent = minimal default set. |
| `required` | No | `true`: plugin imposed by the host. Always enabled, no switch in the extensions list; if its file is missing, its fingerprint does not match or `register()` fails, the app does not start and shows a "Required extension unavailable" screen (ZN 2.84+). |

#### Trust Levels

| Level | Behavior |
|-------|----------|
| `trusted` | Full API, no filtering. Reserved for YPSI-signed plugins. |
| `community` | API filtered by declared `permissions`. Unauthorized members are absent from the `api` object. |

#### Available Permissions

**Stores (read-only):** `stores:dossier:read`, `stores:selection:read`, `stores:view:read`, `stores:report:read`, `stores:insights:read`, `stores:query:read`, `stores:tagSet:read`, `stores:tab:read`, `stores:ui:read`

**Stores (read + write):** `stores:dossier:write`, `stores:report:write`, `stores:tagSet:write`, `stores:tab:write`, `stores:ui:write`

**Data:** `repositories:read`, `repositories:write`, `pluginData:readwrite`, `db:direct`

**Events & notifications:** `events:subscribe`, `toast`, `ui`

**Services:** `services:export`, `services:import`, `services:navigate`, `pluginServices` (services between plugins)

**Collaboration:** `collab:read` (presence in the shared dossier, `api.collab`)

**DataLake:** `datalake:read` (the reads of `api.datalake`), `datalake:write` (all of `api.datalake`: writing, removal, promotion)

**Advanced access:** `fileService`, `encryption`, `network:fetch`, `writeLock`

**UI slots:** `slots:ui`, `slots:contextMenu`, `slots:keyboard`, `slots:exportImport`

A `community` plugin without a `permissions` field receives the minimal default set: `stores:dossier:read`, `stores:selection:read`, `stores:view:read`, `stores:ui:write`, `pluginData:readwrite`, `events:subscribe`, `toast`, `ui`, `slots:ui`, `slots:contextMenu`.

A plugin with `stores:dossier:read` (without `write`) receives a read-only store — actions (like `createElement`, `deleteElement`) are replaced by no-ops that log an error to console.

#### Manifest v1 (backward compatible)

```json
{
  "plugins": [
    { "id": "my-plugin", "file": "my-plugin.js" }
  ]
}
```

A manifest without `manifestVersion` is treated as v1. All plugins receive the full API (identical behavior to ZN < 2.39.0). A console warning encourages migration to v2.

#### Generating the integrity hash

```bash
# With the ZN script:
node scripts/plugin-hash.mjs plugins/my-plugin.js

# Or directly:
sha256sum plugins/my-plugin.js | cut -d' ' -f1
```

Place this file at `dist/plugins/manifest.json` (or `public/plugins/manifest.json` during development).

### Plugin File Format

Each plugin is an ES module that exports a `register` function:

```javascript
// plugins/my-plugin.js
export function register(api) {
  const { registerPlugin, React, icons } = api;

  // Register card on home page
  registerPlugin('home:card', {
    id: 'my-plugin',
    name: 'My Plugin',
    description: 'What this plugin does.',
    icon: 'Brain',
    version: '1.0.0',
  });

  // Register into other slots with pluginId for disable/enable support
  registerPlugin('contextMenu:element', {
    id: 'my-plugin-action',
    label: 'My Action',
    icon: 'Brain',
    pluginId: 'my-plugin',
    action: (ctx) => { console.log('Selected:', ctx.elementIds); },
  });
}
```

### API Surface

The `api` object passed to `register()` provides:

**Plugin registration:**

| Property | Description |
|----------|-------------|
| `registerPlugin(slot, extension, pluginId?)` | Register an extension into a slot |
| `registerPlugins(slot, extensions, pluginId?)` | Register multiple extensions at once |
| `isPluginDisabled(id)` | Check if a plugin is disabled |

**React & UI:**

| Property | Description |
|----------|-------------|
| `React` | The app's React instance (same instance — hooks work) |
| `icons` | All lucide-react icons |
| `i18n` | i18next instance (`addResourceBundle`, `t()`) |

**Zustand stores (read/write app state):**

| Property | Description |
|----------|-------------|
| `stores.useDossierStore` | Elements, links, assets, comments, CRUD actions |
| `stores.useSelectionStore` | Current canvas selection (element/link IDs) |
| `stores.useViewStore` | Current dossier ID, viewport, filters |
| `stores.useReportStore` | Report sections, add/update/delete |
| `stores.useInsightsStore` | Graph analysis: clusters, centrality, bridges |
| `stores.useQueryStore` | Query applied on the canvas: elements and links found |
| `stores.useTagSetStore` | TagSets: create, update, suggested properties |
| `stores.useTabStore` | Canvas tabs: create, rename, members |
| `stores.useUIStore` | UI state. Notifications: `api.toast` (`toasts`, `openModal` and `closeModal` have no effect; render a plugin modal in the `app:global` slot) |

Only the members declared in `types/plugin-api.d.ts` are stable. The stores expose other internal fields and functions: they can change or disappear from one version to the next without notice (several, never called, were removed after 2.87.0: `openSidePanel`, `toggleSidePanel`, `panTo`, `clearElementSelection`, `toggleFilter`...). To open a plugin tab, use `setSidePanelTab(id)` from `useUIStore`.

**Database repositories (direct DB access):**

| Property | Description |
|----------|-------------|
| `repositories.elementRepository` | `getByDossier(id)`, `getById(id)`, etc. |
| `repositories.linkRepository` | `getByDossier(id)`, `getById(id)`, etc. |
| `repositories.dossierRepository` | `getAll()`, `getById(id)` |

**Services & utilities:**

| Property | Description |
|----------|-------------|
| `db` | Dexie database instance (direct IndexedDB access) |
| `fileService` | OPFS file management (`getAssetFile`, `getAssetUrl`, `extractAssetText`) |
| `generateUUID()` | Generate a UUID v4 |
| `pluginData.get(dossierId, key)` | Read from persistent plugin storage (pluginId auto-injected) |
| `pluginData.set(dossierId, key, value)` | Write to persistent plugin storage |
| `pluginData.remove(dossierId, key)` | Delete from persistent plugin storage |
| `pluginData.getGlobal(key)` | Read global data (not tied to a dossier) |
| `pluginData.setGlobal(key, value)` | Write global data |
| `pluginData.removeGlobal(key)` | Delete global data |
| `pluginId` | The plugin's ID (from manifest) |

> **Dossier files** — add a file with the `dossierStore`'s `addAsset(elementId, file)` or `addLinkAsset(linkId, file)`, which attach it to an element or a link. A file nothing uses (no element, link, image or `asset:<hash>` source) shows in the "Unused files" list (dossier panel, Retention section) and can be erased by the user. A plugin must therefore not keep a file in `db.assets` without attaching it: its own data belongs in `pluginData`.

**Services (export, import, navigation):**

| Property | Description |
|----------|-------------|
| `services.exportDossier(dossierId)` | Produce a complete ZIP snapshot of a dossier (returns `Promise<Blob>`) |
| `services.importDossier(blob, options?)` | Import a ZIP into an existing or new dossier |
| `services.navigateTo(path)` | Internal react-router navigation (`/`, `/dossier/:id`) |

**Event bus (react to data changes):**

| Property | Description |
|----------|-------------|
| `events.on(eventType, callback)` | Subscribe to an event. Returns an unsubscribe function |
| `events.onAny(callback)` | Receive every event, plugin ones included (ZN 2.83+) |
| `events.emit(type, dossierId, meta?, entityId?)` | Emit a `<pluginId>:<name>` event (ZN 2.83+) |

**Toast / Notifications:**

| Property | Description |
|----------|-------------|
| `toast.success(message, options?)` | Success notification (default duration: 3000ms) |
| `toast.error(message, options?)` | Error notification (default duration: persistent) |
| `toast.warning(message, options?)` | Warning notification |
| `toast.info(message, options?)` | Info notification |
| `toast.dismiss(id)` | Dismiss a toast by its ID |

**At-rest encryption:**

| Property | Description |
|----------|-------------|
| `encryption.applyToDatabase(dexieInstance, tables)` | Apply ZN encryption middleware to an external Dexie instance |
| `encryption.onReady(cb)` | Callback when DEK is available. Returns unlisten |
| `encryption.onLock(cb)` | Callback when session is locked. Returns unlisten |
| `encryption.isEnabled()` | True if encryption is active |
| `encryption.isUnlocked()` | True if the DEK is unlocked (available in memory) |
| `encryption.encrypt(plaintext)` | Encrypt an ArrayBuffer with the ZN DEK (AES-256-GCM). Rejects if session is locked |
| `encryption.decrypt(ciphertext)` | Decrypt an ArrayBuffer produced by `encrypt()`. Rejects if session is locked |
| `encryption.onBeforeDisable(cb)` | Callback before encryption is disabled (to decrypt plugin data) |

**TypeScript types:** Copy `src/types/plugin-api.d.ts` into your plugin project for full type definitions (`PluginAPI`, `Element`, `Link`, `ReportSection`, etc.).

### React Components Without JSX

External plugins are plain JavaScript — no JSX transpilation. Use `React.createElement` directly:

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
      }, 'Clicked: ' + count)
    );
  }

  registerPlugin('panel:right', {
    id: 'my-panel',
    label: 'My Panel',
    icon: 'Brain',
    pluginId: 'my-plugin',
    component: MyPanel,
  });
}
```

### Pre-Built Plugins (with JSX)

For larger plugins, use a bundler (Vite, esbuild, Rollup) with shared libraries marked as external. ZN exposes `React`, `ReactDOM`, the JSX runtime, and `Dexie` as globals before loading plugins, so bare `import` specifiers just need to be redirected to the globals.

**Important — Shared dependencies must be externalized:**

ZN and your plugin must share a single instance of these libraries. If your bundler inlines them into the plugin bundle, you will get runtime errors (e.g. "Two different versions of Dexie loaded", broken React hooks).

| Library | ZN auto-rewrites `from "..."` | Must be `external` in bundler |
|---------|-------------------------------|-------------------------------|
| `react` | Yes | **Yes** |
| `react-dom` | Yes | **Yes** |
| `react/jsx-runtime` | Yes | **Yes** |
| `react/jsx-dev-runtime` | Yes | **Yes** |
| `dexie` | Yes | **Yes** |

ZN's plugin loader automatically rewrites bare import specifiers (`from "react"`, `from "dexie"`, etc.) to Blob URL shims that point to the app's instances. But this only works if your bundler **keeps them as bare imports** — if it bundles the library code inline, ZN can't intercept it.

**Vite config for the plugin:**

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

With `external` configured, your bundler keeps `from "react"` and `from "dexie"` as-is in the output. ZN then rewrites them to Blob URL shims at load time.

**Plugin entry point:**

```typescript
// src/index.tsx
import { useState } from 'react';  // kept as bare import → ZN rewrites to its React
import Dexie from 'dexie';          // kept as bare import → ZN rewrites to its Dexie

export function register(api: any) {
  const { registerPlugin } = api;
  // ... use JSX, React hooks, and Dexie normally
}
```

**Why this is needed:** Plugins are loaded via Blob URL (`fetch` + `import(blobUrl)`). In this context, bare specifiers like `import React from 'react'` or `import Dexie from 'dexie'` can't resolve through the module system. ZN's loader rewrites them to Blob URL shims that re-export from globals set before any plugin loads. If your bundler inlines these libraries instead, you get duplicate instances and runtime errors.

### Deployment

1. Build your plugin as an ES module `.js`
2. Copy it to `dist/plugins/` (next to the ZN app)
3. Add an entry to `dist/plugins/manifest.json` (see "Manifest Format" for v1 or v2)
4. If using integrity verification, generate the hash: `node scripts/plugin-hash.mjs dist/plugins/my-plugin.js`
5. Reload the app

For YPSI plugins in the monorepo:
```bash
npm run build:plugins    # Build all plugins + copy + generate manifest v2
npm run dev:plugins      # Build plugins + start dev server
npm run rehash:plugins   # Copy + rehash without rebuild (if already built)
```

### Error Handling

- If `manifest.json` is missing (404): app boots normally, no error
- If a plugin file fails to load: warning logged, other plugins still load
- If `register()` throws: warning logged, other plugins still load
- Plugin errors never crash the app

### Plugin Modals (createPortal)

External plugins cannot add components to the React root. To render modals or overlays, use `React.createPortal` to portal into `document.body`:

```javascript
export function register(api) {
  const { registerPlugin, React } = api;
  const { useState, createElement: h } = React;
  const { createPortal } = await import('react-dom');

  function MyHeaderButton() {
    const [showModal, setShowModal] = useState(false);

    return h(React.Fragment, null,
      h('button', { onClick: () => setShowModal(true) }, 'Open'),
      showModal && createPortal(
        h('div', { className: 'fixed inset-0 z-50 flex items-center justify-center bg-black/30' },
          h('div', { className: 'bg-bg-primary border border-border-default rounded shadow-lg p-6 max-w-md' },
            h('p', null, 'Modal content'),
            h('button', { onClick: () => setShowModal(false) }, 'Close')
          )
        ),
        document.body
      )
    );
  }

  registerPlugin('header:right', MyHeaderButton, 'my-plugin');
}
```

### Legacy aliases (backward compatibility)

Since v2.20.0, ZN renamed "Investigation" to "Dossier" everywhere. To avoid breaking existing plugins, temporary aliases are exposed:

| Old name | New name | Support |
|----------|----------|---------|
| `stores.useInvestigationStore` | `stores.useDossierStore` | Alias available |
| `repositories.investigationRepository` | `repositories.dossierRepository` | Alias available |
| `getState().currentInvestigation` | `getState().currentDossier` | Alias available |
| `element.investigationId` | `element.dossierId` | **No alias** — data uses `dossierId` |

> **These aliases will be removed in a future major version.** Migrate your code to the new names as soon as possible. In particular, any filtering on `element.investigationId` returns `undefined` — use `element.dossierId`.

### Security and Permissions (v2.39.0+)

Since v2.39.0, ZN implements a three-level security system for external plugins:

**Integrity verification** — If an `integrity` field is present in the manifest, ZN computes the SHA-256 hash of the downloaded file and compares it. On mismatch, the plugin is rejected.

**Trust levels** — Each plugin is either `trusted` (full API) or `community` (API filtered by permissions). See the "Manifest Format" section for details.

**Permission sandbox** — `community` plugins receive a filtered `api` object. Unauthorized members are absent (not `undefined`, but absent). Test for them with `if (api.stores?.useDossierStore)`.

**Limitations** — This is not a strict sandbox (memory/process isolation). A determined `community` plugin can still access browser globals (`window.indexedDB`, `fetch`). The system protects against accidental misuse and opportunistic abuse, not deliberately malicious code. Only the server administrator can place files in `dist/plugins/`.
- Review plugin code before deployment, as plugins have full access to the ZN API and IndexedDB data

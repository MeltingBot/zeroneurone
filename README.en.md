# ZeroNeurone

<p align="center">
  <img src="media/zeroneurone.png" alt="ZeroNeurone" width="400">
</p>

**Cognitive amplification tool for analysts and investigators**

An infinite whiteboard with graph-analysis capabilities.

*Language: [Français](README.md) | English*

![Version](https://img.shields.io/badge/version-3.0.2-blue)
![License](https://img.shields.io/badge/license-EUPL--1.2-blue)
![React](https://img.shields.io/badge/React-19-61dafb)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6)
![PWA](https://img.shields.io/badge/PWA-ready-5A0FC8)
![i18n](https://img.shields.io/badge/i18n-11%20languages-orange)

User documentation: [doc.zeroneurone.com](https://doc.zeroneurone.com)

## Philosophy

- **The human stays in control** — no automatic actions, no artificial intelligence; suggestions only on demand.
- **100% local by default** — NeuroneDB and IndexedDB, in the browser; works offline, data never leaves without an explicit action. Two exceptions, both triggered by the user: map tiles and place search (OpenStreetMap/Nominatim).
- **The visual is the analysis** — position, colours and shapes carry the meaning the user gives them.
- **Zero imposed ontology** — users create their own concepts; no entity type is forced.

> [!WARNING]
> **Back up your data.** Everything is stored in the browser, and nowhere else. Clearing the site data, reinstalling the browser or losing its profile erases the dossiers. There is no copy on a server.
>
> - **Full backup**: home page > **Storage** > **Export all**. The archive holds every dossier in full (elements, links, groups, tabs, comments, queries, report, attached files, closure and retention), plus the tag sets, icons and import templates. Each dossier's DataLake is included; a shared DataLake is exported from its own window. **Import** restores it, adding to the existing dossiers.
> - **One dossier**: in the dossier, **Export** > **Backup** > **ZIP**; or **Export ZIP** in the menu of its card on the home page.
> - **Automatic**: the VaultNeurone extension sends encrypted backups to S3 or WebDAV.
> - With encryption at rest, the data is lost without the password: there is no recovery.
>
> Full backups made before version 2.88 hold no tabs, groups, comments or saved queries: make a new one.

## Features

### Canvas
- Create elements by double-clicking, links by drag and drop
- Multi-selection, copy/paste, alignment, automatic layouts (force, hierarchical, circular, grid, scatter)
- Customisable appearance: colours, shapes, sizes, Lucide icons or your own SVG icons
- Nested groups, annotations, minimap, snapping grid
- **Tabs**: up to 10 thematic spaces per dossier (hypothesis, actor, period); elements from other tabs linked to the current one show as ghosts
- Undo / redo for every operation, element merges included

### Data
- **Elements and links** with Markdown notes, tags, typed properties, source, dates, geolocation (point or area)
- **Tag sets**: appearance and properties bound to a tag, exported with the dossier
- **Attachments**: images (HEIC included), PDF, documents, EML emails and their attachments, with preview and text and metadata extraction (SHA-256, EXIF, PDF/DOCX/XLSX, email headers)
- **Information evaluation**, chosen per dossier:
  - confidence from 0 to 100%;
  - Europol 4x4 grid (Article 29 of Regulation (EU) 2016/794): source reliability A/B/C/X and information accuracy 1 to 4;
  - NATO Admiralty 6x6 code.

### DataLake
- **Large volumes outside the graph**: bulk import of CSV, TSV, JSON, GeoJSON, XLSX, ODS and Parquet; beyond 100,000 rows, the data goes to the dossier's DataLake
- **Exploration** in the panel, canvas, map, timeline and matrix; a row or a link is added to the graph on demand
- **Tags**: views limited to the checked tags, colour and renaming of a tag
- **Shared DataLakes** across dossiers, each with its page (graph, map, table, query editor)

### Views
- **Canvas**: main graph
- **Map**: MapLibre GL JS, vector and satellite base maps, 3D buildings, time navigation
- **Timeline**: virtualised chronology (10,000+ elements)
- **Matrix**: sortable, filterable and editable table, CSV export

### Search, filters and queries
- Full-text search (`Ctrl+K`) and search-and-replace, in plain text or as a regular expression
- Filters by tags, properties, confidence or grading, dates; saved views
- **ZNQuery**: structured query language (`tag = "person" AND confidence > 50`), with a visual builder and saved queries, served by NeuroneDB indexes

### Graph analysis
- Communities (Louvain), centrality (degree, betweenness), bridges between clusters
- Shortest path, focus mode on the N-level neighbourhood, isolated nodes
- Label similarity to spot duplicates
- On-demand link suggestions: shared values and sources, zone containment, nearby places, meetings (same place, same time); the analyst accepts or dismisses, the link keeps the evidence

### Report and synthesis
- Report written in Markdown with clickable references to elements
- Synthesis generated from the graph (HTML, Markdown, JSON)
- Interactive HTML export (report + navigable graph) and printing through the browser

### Import and export
- **Native**: ZIP (data + attachments, optional encryption) and JSON ([documented format](docs/json-import-format-en.md))
- **Graphs**: CSV, GraphML, GEXF, GML, DOT (Graphviz), Gephi Lite, Excalidraw, Mermaid (import, and copy a selection as Mermaid or DOT)
- **i2 Analyst's Notebook**: ANX and ANB import, ANX export
- **Obsidian**: vault export (Markdown notes, wikilink relations, one canvas per tab)
- **Intelligence and OSINT**: STIX 2.1, OSINT Industries, Graph Palette, PredicaGraph, OSINTracker
- **Specialised**: GEDCOM 5.5.1/7.0 and GeneWeb (genealogy), FEC (French accounting entries file, as a financial-flow graph)
- **Any JSON** through a mapping assistant with reusable templates; also by pasting onto the canvas
- **Images**: high-resolution PNG, SVG; **geography**: GeoJSON
- Import into the open dossier, with visual placement

### Collaboration
- Real-time sync (Yjs), end-to-end encrypted (AES-256-GCM)
- Sharing by link: the key stays in the URL fragment and is never sent to the server
- Async mode: changes are kept for 7 days for absent collaborators
- Participants' cursors, selections and presence; attachments and tabs are synced
- Hashed room ID: the server cannot correlate sessions

### Security and retention
- Optional **at-rest encryption** of all local data: AES-256-GCM for NeuroneDB bases and files, XSalsa20-Poly1305 for IndexedDB records, PBKDF2-SHA256 with 600,000 iterations. Session lock with `Alt+L`. Unrecoverable password, no back door. [Technical documentation](docs/encryption-en.md)
- **Retention**: lifetime per dossier, with a warning, read-only, proposed deletion or redaction on expiry

### Extensions
Slot-based plugin system (menus, panels, header, shortcuts, report, import/export). Without plugins, no impact on the application. [Developer guide](docs/plugin-development-en.md)

### Application
- Installable PWA, works fully offline
- 11 languages: French, English, Spanish, German, Italian, Portuguese, Dutch, Polish, Ukrainian, Basque, Catalan
- Guided tutorial and sample dossier
- Partial accessibility: every modal manages focus, buttons have an accessible name, the matrix is announced as a table. The graph itself (canvas, map, timeline) is not yet keyboard-navigable; WCAG AA conformance is not reached.

## Tech stack

| Layer | Technology |
|-------|------------|
| Framework | React 19 + TypeScript + Vite |
| State | Zustand |
| Storage | NeuroneDB (OPFS), Dexie.js (IndexedDB) |
| Canvas | React Flow |
| Map | MapLibre GL JS |
| Analysis | Graphology |
| Search | MiniSearch (full text), NeuroneDB indexes (ZNQuery) |
| Sync | Yjs + y-websocket |
| Cryptography | Web Crypto API (AES-256-GCM), tweetnacl (XSalsa20-Poly1305) |
| Style | Tailwind CSS |
| Tests | Vitest, Playwright |

## Installation

Requirement: Node 22.13 or later.

```bash
git clone https://github.com/MeltingBot/zeroneurone.git
cd zeroneurone
npm install
npm run dev
```

The application runs at `http://localhost:5173`.

For deployment, `docker-compose.yml` provides the application and the relay server behind Traefik.

For a plain Apache host, including under a sub-directory (`VITE_BASE=/Zeroneurone/ npm run build`), see [docs/deploiement-apache-fr.md](docs/deploiement-apache-fr.md) (in French).

## Usage

### Keyboard shortcuts

| Action | Shortcut |
|--------|----------|
| Search | `Ctrl+K` |
| Copy / Cut / Paste | `Ctrl+C` / `Ctrl+X` / `Ctrl+V` |
| Duplicate | `Ctrl+D` |
| Undo / Redo | `Ctrl+Z` / `Ctrl+Shift+Z` |
| Delete selection | `Delete` / `Backspace` |
| Select all links | `Ctrl+Shift+A` |
| New element / group / annotation | `E` / `G` / `N` |
| Canvas / Map / Timeline / Matrix view | `1` / `2` / `3` / `4` |
| Lock the session (encryption) | `Alt+L` |

### Canvas

| Action | Result |
|--------|--------|
| Double-click on the canvas | Create an element |
| Drag from one element to another | Create a link |
| Drag from an element to empty space | Create a linked element |
| Right-click | Context menu |
| Mouse wheel | Zoom |

### Collaboration

1. Open a dossier and click **Share**
2. Enter the sync server URL (once)
3. Turn on async mode if collaborators work at different times
4. Send the share link; collaborators open it to join

> In async mode, keep the share link: it is the only way to join the session and decrypt the data.

The bundled relay server (`relay/index.js`) handles real-time and async mode:

```bash
npm run relay-server   # ws://localhost:4444
```

## Architecture

### Storage
- **Dossiers** (elements, links, views, report, tabs, queries, comments) and **DataLake**: one NeuroneDB base per dossier, in OPFS ([`packages/neuronedb/`](packages/neuronedb/))
- **Settings and indexes** (dossier list, tag sets, icons, import templates, file metadata): IndexedDB via Dexie. Without OPFS (private browsing in some browsers), dossiers stay in IndexedDB
- **Files**: OPFS, deduplicated by SHA-256
- **Sync**: Y.Doc with local IndexedDB persistence
- **Search index**: MiniSearch, rebuilt on load

### Collaboration security

```
┌─────────────┐            ┌─────────────────┐            ┌─────────────┐
│  Client A   │◄──────────►│  Relay server   │◄──────────►│  Client B   │
│ Key: xxxxx  │ encrypted  │ (only sees      │ encrypted  │ Key: xxxxx  │
└─────────────┘            │  ciphertext)    │            └─────────────┘
                           └─────────────────┘
```

- Key generated on the client, passed only in the URL fragment (`#key=...`)
- The server only relays encrypted data

## Development

```bash
npm run dev                            # development server
npx tsc --noEmit -p tsconfig.app.json  # TypeScript check
npm run test:unit                      # unit tests (Vitest)
npm run test:e2e                       # end-to-end tests (Playwright)
npm run lint                           # ESLint
npm run build                          # production build
```

The data format is described in [docs/json-import-format-en.md](docs/json-import-format-en.md).

## Contributing

Contributions are welcome: open an issue or a pull request.

## License

[EUPL-1.2](LICENSE) - Yann PILPRÉ 2026. Versions 2.x and earlier remain under the MIT licence.

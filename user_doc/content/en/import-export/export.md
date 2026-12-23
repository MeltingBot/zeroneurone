---
title: "Export"
weight: 1
---

# Export a Dossier

Save and share your dossiers in various formats.


{{< screenshot "export-dialog.webp" "Export dialog" >}}

## Open Export

Menu **⋯** → **Export**

Formats are grouped by use: **Backup** (ZIP, JSON), **Graph** (GraphML, GEXF, GML, DOT, ANX), **Data** (CSV, GeoJSON), **Notes** (Obsidian) and **Image** (PNG, SVG, PDF). Pick a format, set its options if it has any, then **Export**. The window reopens on the last format used.

## Redacted Export

The **Redact** box produces an export without identifying information, in every format. It is checked by default while anonymous mode is on. The export asks for confirmation first. The dossier itself is not changed.

| Removed | Kept |
|---------|------|
| Labels (replaced by `███ 1`, `███ 2`… for elements, `███` for links) | Graph structure: elements, links, groups, link directions |
| Notes, sources, properties, event labels and descriptions | Canvas positions, appearance, tags |
| Locations of elements and events | Dates and events (without their text) |
| Attached files, comments, report, queries and query history | Confidence and grading |
| Dossier name, description, author, tags and properties; tab and view names (numbered) | Tabs and views (without their search or query) |
| Data added by extensions (ZIP) | |

Elements are numbered rather than all named `███`: the graph stays readable, and formats that identify an element by its label (ANX, Obsidian) do not merge them.

In PNG, the canvas is captured in anonymous mode, without element images. The file is named `redacted_{date}_{time}.{extension}` (`redacted_canvas_…` for images), without the dossier name.

Tags are kept: a tag holding a name ("Smith family") therefore appears in the export.

---

## SHA-256 fingerprint

After a ZIP, encrypted ZIP or JSON export, the export window stays open and shows the **SHA-256 fingerprint** of the downloaded file, with a button to copy it. From the dossier list, the fingerprint is shown in a small window.

- Write it down elsewhere (official report, document, email). At the import, ZeroNeurone shows the one of the file received (see [Import]({{< relref "import#integrity-check" >}})). Anyone can also compute it again without ZeroNeurone and check that the file has not changed: `sha256sum file.zip` on Linux, `shasum -a 256 file.zip` on macOS, `Get-FileHash file.zip` on Windows.
- The fingerprint applies to **that file only**. Two exports of the same dossier, even with no change in between, give two different fingerprints (export date, names of the attached files in the archive): keep and hand over the file whose fingerprint you wrote down.
- The ZIP archive also contains `SHA256SUMS`, the fingerprint of each of its files (ZIP option **Include the SHA fingerprint**, checked by default). Once the archive is unzipped, `sha256sum -c SHA256SUMS` checks them; the import checks them too (see [Import]({{< relref "import" >}})).

{{< hint warning >}}
`SHA256SUMS` detects a file damaged or changed after the export, not a deliberate change: whoever changes a file can rewrite the list too. Only the fingerprint written down elsewhere can show it.
{{< /hint >}}

## Available Formats

### ZIP (Recommended)

**Complete format** including metadata and attached files.

| Property | Value |
|----------|-------|
| Extension | `.zip` |
| Content | JSON + files |
| Attached files | ✅ Included |
| Usage | Backup, complete transfer |

Archive structure:

```
dossier_2024-01-15.zip
├── dossier.json          # Complete metadata
├── SHA256SUMS            # Fingerprint of each file
└── assets/               # Attached files
    ├── a1b2c3.pdf
    ├── d4e5f6.png
    └── ...
```

When the dossier has a DataLake, the archive holds it too, in an `imported/` folder. A redacted export leaves it out.

{{< hint info >}}
**Recommended** for backup and transfer between machines.
{{< /hint >}}

While the archive is built (ZIP, encrypted ZIP, Obsidian vault), from the dossier or from the dossier list, a window follows the progress: attached files, dossier data, compression, encryption.

---

### DataLake

**The DataLake alone**, without the graph, as a `.zip` (`.znzip` when encrypted). Offered under **Backup** when the dossier has a DataLake. The archive is imported back into a dossier that has no DataLake yet; otherwise the import is refused ("This dossier already has a DataLake").

---

### JSON

**Metadata only** without files.

| Property | Value |
|----------|-------|
| Extension | `.json` |
| Content | Structured metadata |
| Attached files | ❌ Not included |
| Usage | Integration, lightweight backup |

Content:

```json
{
  "version": "1.5",
  "exportedAt": "2024-01-15T10:30:00Z",
  "investigation": { ... },
  "elements": [ ... ],
  "links": [ ... ]
}
```

The file is indented to stay readable. Check **Compact (no formatting)** to write it on one line: it is smaller, and imports back the same way.

---

### CSV

**Spreadsheet** with elements, links and events in tabular format.

| Property | Value |
|----------|-------|
| Extension | `.csv` |
| Content | Unified table |
| Attached files | ❌ Not included |
| Usage | Excel, LibreOffice, external analysis |

Columns:

| Column | Description |
|--------|-------------|
| type | "element", "link" or "event" |
| label | Name (event label for "event") |
| from / to | Source/target (links); for "event", `from` = parent element |
| notes | Notes / description |
| tags | Tags separated by ; |
| confidence | 0-100 |
| cotation_echelle / cotation_source / cotation_info | Europol or Admiralty grading (see [evaluation]({{< relref "features/evaluation" >}})) |
| date / end_date | Event date and optional end (events) |
| start_date / end_date | Period (links) |
| fuseau | Source time zone; the row's times are written in this zone |
| ... | Custom properties |

Date formats: see [Dates and Time Zones]({{< relref "features/dates-timezones" >}}).

**Events** attached to elements are exported as `type=event` rows: an export → import round-trip rebuilds the timeline identically.

Options:

| Option | Effect |
|--------|--------|
| Content | **All** (re-importable as a graph), **Elements** (with their events) or **Links** only. Links keep the names of their elements in `de` / `vers` |
| Separator | Comma, semicolon or tab. Excel in some locales (French, German…) expects the semicolon |
| Excel compatible | Gets the file ready for a double-click in Excel: UTF-8 mark (BOM) for accented characters, and the separator Excel expects in the interface language (comma in English, semicolon otherwise). The separator can still be changed |

The ZeroNeurone import recognises these three separators (and `|`) as well as the UTF-8 mark.


---

### GraphML

**Graph format** for network analysis tools.

| Property | Value |
|----------|-------|
| Extension | `.graphml` |
| Content | XML graph |
| Attached files | ❌ Not included |
| Usage | Gephi, yEd, Cytoscape |


---

### GEXF

**Native Gephi format** with visual attributes (positions, colors, sizes).

| Property | Value |
|----------|-------|
| Extension | `.gexf` |
| Content | XML graph (GEXF 1.3, `viz` namespace) |
| Attached files | ❌ Not included |
| Usage | Gephi |

The graph opens in Gephi with the same layout and colors as on the canvas. Positions preserved (Y axis adjusted for an upright rendering), colors converted to RGB, notes and tags as node attributes, confidence as an edge attribute. Link direction is preserved (`forward`/`backward`/bidirectional).

---

### GML

**Text format** readable by Gephi, yEd, Cytoscape, NetworkX and igraph.

| Property | Value |
|----------|-------|
| Extension | `.gml` |
| Content | GML text (nodes, edges, `graphics`) |
| Attached files | ❌ Not included |
| Use | NetworkX, igraph, yEd, Cytoscape |

Positions (node center), sizes, shapes, colors, notes, tags, confidence and properties are exported. Each edge states its arrows (`targetArrow`, `sourceArrow`): links without an arrow stay undirected. Nodes get numeric ids; property names are reduced to letters, digits and `_`.

GML only accepts ASCII: accents and other special characters are written as codes (`é` → `&#233;`), as NetworkX requires. Software that does not decode them will show them as is; for Gephi, prefer GEXF.

With NetworkX, if several elements share a label, read the file with `nx.read_gml(path, label='id')`.

---

### DOT (Graphviz)

**Text format** of Graphviz, readable by Graphviz, NetworkX and Gephi.

| Property | Value |
|----------|-------|
| Extension | `.dot` |
| Content | DOT graph (`digraph` as soon as one link has an arrow, else `graph`) |
| Attached files | ❌ Not included |
| Usage | Graphviz, NetworkX, analysis tools |

Labels, shapes, colors, dashed borders, notes (`tooltip`), tags, confidence, source and properties are exported. Each link states its direction (`dir`): links without arrows stay undirected. Positions are written in points and pinned (`pos="x,y!"`): `neato -n -Tsvg file.dot` draws the graph as it is on the canvas, whereas `dot` computes its own layout.

Nodes keep their original DOT id when they come from a DOT import, else `n0`, `n1`… Exporting then reimporting gives back the same elements, links and positions.

To copy only part of the graph: select at least two elements, then **right-click → Copy as → DOT (Graphviz)**.

---

### ANX (i2 Analyst's Notebook)

*This project is not affiliated with IBM, i2 Group, N. Harris Computer Corporation, or any other vendor. "i2", "i2 Analyst's Notebook", and "ANB" are trademarks of their respective owners (nominative use).*

**i2 exchange format**, to hand a chart over to an analyst working in Analyst's Notebook.

| Property | Value |
|----------|-------|
| Extension | `.anx` |
| Content | i2 XML (entities, links, types, attributes) |
| Attached files | ❌ Not included |
| Use | i2 Analyst's Notebook |

The file opens directly in Analyst's Notebook, with no import specification. Canvas positions, colours, link direction and line width are preserved. So is the route of links drawn by hand: with the **straight** curve, the bend points; with the **orthogonal** curve, the reshaped corners. They become the corners of the link in i2, which keeps them in place when entities move. An automatic route and curved links arrive straight: i2 lays them out freely. With **Multiple links** set to "Single" or "One per direction" (Views panel), the links of a pair are sent with that multiplicity: Analyst's Notebook shows them merged the same way. Each element's first tag becomes its i2 entity type, further tags become attributes, and properties carry their type wherever i2 has an equivalent: numbers, dates and booleans survive, other types are sent as text.

The properties shown on the canvas (**Views** panel) reach i2 with **Show on chart**, **Value** and **Class name** ticked: they show under the entity or link ("Brand Audi A6 estate") with no setting in Analyst's Notebook. The other properties are sent without being shown. Numbers keep their decimals. When two entities are merged in i2, texts are combined with a space, numbers are added (i2's default, coordinates included), the latest date is kept and flags are combined with an OR.

**Images**: the first image attached to an element shows in Analyst's Notebook instead of its type's icon. It is reduced to 128 pixels at most and made square (transparent edges), then embedded in the file as a custom icon: nothing to install. Analyst's Notebook copies these icons into its icon library, **on the computer that opens the file**, where they remain after the chart is deleted: keep this in mind for photos of people. Each image is named after its content, so that another chart never shows another's image. A redacted export carries no image.

**Options**: **Element images**, **Shown properties** and **Link routes**, ticked by default, decide whether the images, the display of properties on the chart and the corners of links are part of the export. Unticked, the images are not sent, every property reaches i2 without being shown, and every link arrives straight.

Some ZeroNeurone notions have no i2 counterpart and are not carried over. Groups and annotations are not exported; elements inside a group are placed at their actual position and keep the group name in an attribute. A geographic area is reduced to its centre point, a date range to two attributes, and shapes, custom sizes and attached media other than the first image are lost. A link with an endpoint that is not exported is dropped, so that no reference points at nothing.

i2 merges entities that share an identity. Two elements with the same label (namesakes) therefore get distinct identities, `Jean Martin` and `Jean Martin (2)`, while keeping the same label shown in Analyst's Notebook.

The confidence level is sent as i2 grade 1 (1 to 5). In a dossier using the [Europol or Admiralty model]({{< relref "features/evaluation" >}}), source reliability is sent as grade 1 and information accuracy as grade 2, by position in the grid (A = 1).

A [graded event]({{< relref "features/evaluation" >}}) sends its grades the same way on its card. A graded property is followed by a "Phone (cotation)" attribute holding the code (`B2`, `70%`).

The native binary `.anb` format is not offered for export: its structure is not publicly documented. ZeroNeurone can read it, but writing a file i2 accepts would mean reproducing the whole palette and internal styles.

---

### Obsidian (vault)

**Obsidian vault**: one Markdown note per element, to carry the analysis on in Obsidian.

| Property | Value |
|----------|-------|
| Extension | `.zip` |
| Content | `.md` notes, `.canvas` files, report |
| Attached files | ✅ Included |
| Use | Obsidian (graph, backlinks, Dataview, Bases) |

Archive structure:

```
case_2024-01-15_obsidian.zip
└── Case/                     # The vault
    ├── Case.md               # Index: description, canvases, report, notes
    ├── Elements/             # One note per element (and per group)
    │   ├── Person/           # "One folder per main tag" option
    │   └── Vehicle/
    ├── Canvas/               # One .canvas file per tab
    ├── Report/               # The report, references turned into links
    └── attachments/          # Attached files
```

Unzip the archive, then in Obsidian choose **Open folder as vault** and select the folder named after the ZN dossier. Folder and section names follow the ZeroNeurone language.

When exporting, choose how notes are filed:

- **One folder per main tag**: notes are filed by **main tag** (the element's first tag), one sub-folder per entity type. Untagged elements stay at the root of the elements folder. To change where an element is filed, reorder its tags in the detail panel (see [Tags and Properties]({{< relref "features/tags-properties" >}})).
- **Flat folder**: all notes in the same folder.

Each note carries as properties (frontmatter) the element's tags, confidence, grading, source, dates, location (`location`, compatible with the Map View plugin), parent group and properties; a graded property is followed by a "Phone (cotation)" property (`B2`, `70%`). The element's notes form the body, followed by its events (with their grading and properties) and attached files.

In sources (`source` property, relations, events), a link to a dossier file becomes a link to its copy in `attachments/`. This applies to `asset:` links and to extension links that point to a file, such as highlighted passages: those open the PDF at the right page (`[[attachments/PV.pdf#page=3|PV.pdf p.3]]`). The `source` property is a list, one entry per source.

Obsidian has no typed links, so relations are written three ways:

- a **Relations** section in each note, with the label, direction (→, ←, ↔), dates, confidence, source, properties and notes of the link. Relations show up in the graph view and in backlinks;
- one property per relation label in the originating note (`employed by: [[ACME]]`), queryable with Dataview or Bases. An undirected relation is written on both sides;
- one **Canvas** file per tab, reproducing the canvas layout with link labels, colours and direction. Groups become Canvas groups, annotations become text cards.

{{< hint warning >}}
`.canvas` files point to notes by their path from the vault root. If you copy the export into a sub-folder of an existing vault, notes and their links still work, but the canvases no longer find their notes.
{{< /hint >}}

---

### GeoJSON

**Geographic format** for GIS tools.

| Property | Value |
|----------|-------|
| Extension | `.geojson` |
| Content | FeatureCollection |
| Attached files | ❌ Not included |
| Usage | QGIS, ArcGIS, Leaflet, Mapbox |

Content:

- **Geolocated elements** → Point
- **Geolocated events** → Point of type `event`, tied to its element (`element`, `elementId`)
- **Links between geolocated elements** → LineString

A graded property is followed by a "prop_Phone (cotation)" field. When a GeoJSON exported by ZeroNeurone is imported, this grading goes back onto the property; event points are skipped.

{{< hint warning >}}
Only elements and events with coordinates are exported.
{{< /hint >}}


---

### DataLake (Parquet)

**The DataLake as tables**, to analyse it outside ZeroNeurone (DuckDB, pandas, Polars…). Offered under **Data** when the dossier has a DataLake.

| Property | Value |
|----------|-------|
| Extension | `.zip` (standard ZIP, plain or AES-256 encrypted) |
| Content | `elements.parquet`, `links.parquet` |
| Attachments | ❌ Not included |
| Use | Analysis in SQL or Python |

Columns:

- **Elements**: `id`, `label`, `tag`, `lat`, `lng`, `date`, `source`, `notes`, `scope`, then **one column per property** of the DataLake (empty for rows without it)
- **Links**: `id`, `from`, `to`, `type`, `date`, `lat`, `lng`, `source`, `notes`, `scope`, then one column per property
- A property whose values are all numbers, booleans or dates becomes a column of that type; the others are text (an object or a list as JSON)
- Two properties differing only by letter case (`city`, `City`): the second becomes `City (2)`, as does any property named like a fixed column
- `date_only` is true when `date` is a calendar day (its UTC midnight), not an instant. Imported again (mass import), such a row keeps its day (YYYY-MM-DD) and `date_only` is not kept as a property

Example in DuckDB, once extracted:

```sql
SELECT city, count(*) FROM 'elements.parquet' GROUP BY city;
```

During the export, the progress window follows the reading of the DataLake ("DataLake: N%"). Redaction does not apply to the DataLake: the export stays blocked while **Redact** is checked.

**Encrypted with password**: a standard ZIP encrypted in AES-256, opened with 7-Zip, Keka, The Unarchiver or bsdtar (Windows File Explorer and the macOS Archive Utility cannot open it). This choice is preselected when ZeroNeurone's storage is encrypted.

{{< hint warning >}}
**Use a long, random passphrase.** The ZIP AES format fixes the password-to-key derivation at 1,000 iterations (PBKDF2-SHA1), with no setting, against 200,000 (PBKDF2-SHA256) for the `.znzip` and 600,000 for ZeroNeurone's encryption. Whoever gets the file can therefore try passwords about 200 times faster than against a `.znzip`. AES-256 itself stays strong: the weak point is the password alone.
{{< /hint >}}

---

### PNG (Image)

**Visual capture** of the canvas.

| Property | Value |
|----------|-------|
| Extension | `.png` |
| Content | Bitmap image |
| Resolutions | 1x, 2x, 3x, 4x |
| Usage | Report, presentation |

The image shows the part of the canvas on screen, without the grid or the minimap, on a white background. Tick **Transparent background** to lay it on a coloured slide or document. In the dark theme, text drawn straight on the background (annotations, link labels) is light: export in the light theme for a white-background document.


---

### SVG (Vector)

**Editable vector image**.

| Property | Value |
|----------|-------|
| Extension | `.svg` |
| Content | Vector graphic |
| Usage | Inkscape, Illustrator, printing |

{{< hint info >}}
Ideal format for high-quality printing and graphic editing.
{{< /hint >}}

---

### PDF (Print)

**The graph on one sheet**, A0 to A4, to print or save as PDF.

| Property | Value |
|----------|-------|
| Extension | `.pdf` (through the browser) |
| Content | Vector graphic on white |
| Sizes | A0, A1, A2, A3, A4 |
| Orientation | Auto, Portrait, Landscape |
| Usage | Plotter, wall display, paper file |

**Export** opens the browser's print window. To get a file, choose **Save as PDF** as the destination. The graph is fitted to the sheet, with a 10 mm margin. In **Auto**, the sheet is turned the way the graph is drawn.

Shapes, links and text stay vector: sharp at any size. The images of the elements come from their original files, at the resolution needed for 300 dpi on the chosen sheet (4096 pixels at most). Other attached files (PDF, documents) keep their thumbnail.

{{< hint warning >}}
Chrome and Edge follow the sheet size. Firefox and Safari may fall back to their default size: check the size and the scale (100%) in the print window.
{{< /hint >}}

For a faithful print, leave the margins on **Default**. The more spread out the graph, the more it is reduced on the sheet: for a large dossier, pick a larger size or a filtered view.

---

### HTML (Interactive Report)

**Self-contained interactive report** with embedded graph.

| Property | Value |
|----------|-------|
| Extension | `.html` |
| Content | Report + SVG graph + JavaScript |
| Attached files | ❌ Not included (thumbnails only) |
| Usage | Sharing, presentation, offline viewing |

Features:
- **Bidirectional navigation**: Click element references in report to zoom on graph, click nodes to scroll to references
- **Table of contents**: Collapsible summary for long reports
- **Info modal**: Dossier metadata and statistics (elements, links, groups count)
- **Theme toggle**: Light/dark mode
- **Markdown export**: Download report as `.md` file (without internal links)
- **Pan & zoom**: Navigate the graph with mouse wheel and drag
- **Search** (Ctrl+K): Search by label and tags with keyboard navigation (arrows + Enter)
- **Tag filtering**: Header popover to show/hide nodes and links by tag
- **Embedded images**: Attached file thumbnails displayed in SVG graph shapes
- **Layout toggle**: Swap report and graph left-right (saved in localStorage)
- **Resizable columns**: Drag handle between report panel and graph (15%-85%)

{{< hint info >}}
Access from the Report panel via the globe icon.
{{< /hint >}}

---

## File Naming

Exported files follow the format:

```
{dossier_name}_{date}_{time}.{extension}
```

Example: `Smith_Case_2024-01-15_10-30-00.zip`



---

**See also**: [Import]({{< relref "import" >}})

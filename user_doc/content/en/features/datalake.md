---
title: "DataLake"
weight: 16
---

# DataLake

A dossier's **DataLake** holds the data imported in bulk: call records, a subscriber directory, transactions, hundreds of thousands of rows. They stay apart from the graph, on disk, and are read through searches and queries, without being loaded into memory. The working graph stays small: only the rows useful to the analysis are copied into it.

A DataLake row is an **element** (a number, a subscriber, an account) or a **link** between two elements (a call, a transfer). Elements have a label, a tag, properties, and possibly a date and a place. Links have a direction, a type and usually a date.

The DataLake is filled by the [bulk import]({{< relref "../import-export/import" >}}) (**Destination** setting: *DataLake*). It exists only for a dossier stored in NeuroneDB (see [Data storage]({{< relref "../reference/data-storage" >}})). For a DataLake common to several dossiers, see [Shared DataLakes]({{< relref "referentials" >}}).

{{< hint info >}}
The DataLake is not shared with collaborators: it stays in this browser. The copies added to the graph are graph elements like any other, shared in collaboration.
{{< /hint >}}

The examples on this page use a dossier whose DataLake holds a directory of 21,000 subscribers and records of 28,000 calls and text messages (fictitious data). The screenshots show the French interface.

---

## Opening the DataLake

The **DataLake** button, on the right of the tab bar, appears when the dossier has a DataLake. When a shared DataLake exists, it opens a menu: **Dossier's DataLake**, then the shared DataLakes by name. A bulk import opens the DataLake once it is written.

While the DataLake is open, the canvas, the map, the timeline and the matrix show its rows instead of the graph, and the right panel opens its **DataLake** tab. **All**, or a canvas tab, goes back to the graph.

On the home page, the dossier's card gives the number of elements in its DataLake ("21,000 elements in the DataLake").

---

## Canvas

{{< screenshot "datalake-canvas.webp" "The DataLake in the Islands layout, a number's record open in the panel" >}}

The toolbar counts the DataLake's elements and links. The canvas draws one point per element, up to 4,000 points in view; beyond that, density cells. Elements already copied into the graph are highlighted.

- **Click** a point: its record opens in the panel.
- **Right-click** a point: **Open**, **Add to graph**, **Only the tag…**
- **Ctrl+click** (**Cmd+click** on Mac): adds the point to the selection. The toolbar shows "N selected", with the addition to the graph and the **Deselect** cross.
- **Shift+drag**: draws a rectangle. The panel lists the elements inside it (**Selection zone**), to check and add to the graph.

**Layout** (toolbar selector, shown as soon as more than one layout is possible):

| Layout | Places the elements | Offered |
|---|---|---|
| **Grid** | in a grid | always |
| **Geographic** | by their latitude and longitude | if elements have a place |
| **Links** | brought together by their links; elements without links in a separate block | if the DataLake has links |
| **Islands** | in groups of elements closely linked to each other (communities), one group next to the other; the rest in a block | if the DataLake has links |

The **Links** and **Islands** layouts are computed on demand, with their progress and a **Cancel** button. When the DataLake changes afterwards, "Layout out of date: the DataLake changed" offers to **Compute again**.

The **Every tag** filter limits the display to some tags (8 at most). In its list, each tag can be renamed and given a colour.

**Temporal** opens the temporal navigator over the DataLake's dates, like the graph's [temporal mode]({{< relref "temporal-mode" >}}). Each window shows the elements dated in that period and both ends of the links dated in that period, 20,000 at most: beyond that, narrow the period. The same navigator serves the map.

---

## Searching and opening a row

The **DataLake** panel starts with a **Search** field.

- Each word looks for the start of a word in the label and the fields indexed for search (`delmas marc` finds "DELMAS Marc"). Capitals and accents are ignored.
- A word equal to a value of a field with few different values (an operator, a technology, a status) filters on that field. The filter is shown under the field ("Filters: …").
- Results are grouped into **Elements** and **Links**. They can be checked, then **Add to graph**.

Clicking a result opens its **record**:

- its fields: source, date, place, properties. Clicking a value searches the DataLake for the elements that have this value; clicking the place, for those within 25 m. The query opens in the **Query** panel;
- **Period**: narrows the record to a period (start, end);
- two histograms of its links over time: "From …" and "To …";
- **Linked to the same elements**: the elements that share correspondents with it, and how many;
- the table of its **linked elements** (200 at most, "171 / 171 linked"): **Linked**, **Out** (links from it), **In** (links to it), **Types**, **Period** (first and last link). Clicking a header sorts the column. A row's chevron unfolds the links with that element.

Clicking a linked element opens its record. The **Path** keeps the records opened; the back arrow goes back one step.

---

## Adding to the graph

{{< screenshot "datalake-added.webp" "Marc Delmas's number and three correspondents copied into the graph, with their links" >}}

A row is added to the graph from its record (**Add to graph**, or its checked linked elements: **Add to graph (element + N)**), search results, a selection zone, the canvas selection, a point's menu, the timeline, the matrix or a query's results. **Add this link alone to the graph** adds one link and its two ends.

- The copy takes the row's label, tag, properties and place.
- The links between the copied elements, and with the elements already in the graph, are copied too: one link per pair of elements, per direction and per type. In the screenshot, 4 elements gave 24 links (calls and text messages, both ways).
- The copies are laid out in a grid at the centre of the view.
- Each copy carries the **DataLake** property: the id of its row. It is read only, and stays as long as the row is in the DataLake.
- A row already copied is not copied twice: its copy is reused. Lists mark it "in the graph".
- A single **Ctrl+Z** undoes the addition.
- 500 elements at most per addition.

From the graph:

- **Locate in the DataLake** (right-click a copy) opens the DataLake on its row.
- **Search the DataLake** (detail of a graph element) searches the DataLake for its label (8 results at most). **Take this element from the DataLake** completes the element with the chosen row: it takes the row's label and the **DataLake** property, its own properties keep their value, and the row's properties it lacks are added.

---

## Map

{{< screenshot "datalake-map.webp" "The places of 21,000 subscribers on the map, in density cells" >}}

The map shows the DataLake's elements that have a place, and counts "N in the DataLake · M in the graph". As on the canvas, a click opens the record, a right-click opens the menu, and the tag filter limits the display.

- The **Density** option draws a heatmap of the DataLake's places instead of points and cells.
- The **Selection** tool › **Select the DataLake rows in a zone** draws a zone: the panel counts and lists the elements inside it ("In the zone: N").
- On the graph's canvas, right-clicking a drawn zone offers **Imported data in this zone**: the DataLake's map opens on that zone.

---

## Timeline

{{< screenshot "datalake-timeline.webp" "The DataLake's timeline narrowed to a few hours, with the list of calls" >}}

The timeline counts the DataLake's dated elements and links, in two histograms ("Dated elements: N", "Dated links: N").

- Clicking a bar narrows the period to it. **Earlier**, **Later**, **Widen the period** and **Whole period** move the period.
- When the period holds 2,000 rows at most, the list is shown, by date; **Elements** or **Links** chooses what it lists. Beyond that, a message asks to narrow the period.
- Clicking a row of the list opens its record. Checked rows are added to the graph; a checked link adds its two ends and their links.

An element is dated by the column chosen as *Date* in the import. If no element is dated, the timeline shows "No dates" and offers **Date with** a property that holds dates, then **Date**: the elements take their date from that property, without a new import.

---

## Matrix

{{< screenshot "datalake-matrix.webp" "The DataLake's matrix filtered on the subscriber, three rows checked" >}}

The matrix lists the DataLake's elements in pages of 200 rows: **Name**, **Type**, **Position**, then one column per property, and **In the graph**.

- **Search** looks for words in the labels and the fields indexed for search.
- A column's **Filter...** field runs a query on the DataLake ("Found: 712"); the search is then unavailable.
- Clicking the name opens the row's record in the panel.
- Checked rows are added to the graph (**Add to graph (N)**); **Check all** checks 500 rows at most. Rows already copied are highlighted.
- The DataLake's matrix cannot be sorted.

---

## Queries

The **DataLake** button of the **Query** panel aims the query at the DataLake. Syntax and predicates specific to the DataLake: see [Query reference]({{< relref "queries/reference" >}}). On the elements found:

- **Add to graph**, as from a list;
- **Group by…** counts the elements per value of a field;
- **Edit the elements found**: **Give a property a value**, **Remove a property** or **Change the tag**, with **Also in the graph** to carry the change over to their copies. **Ctrl+Z** undoes it;
- **Delete from the DataLake** deletes the elements found and their links. It is irreversible; their copies stay in the graph.

---

## Correcting a row

{{< screenshot "datalake-edit.webp" "A DataLake element's record being corrected" 420 >}}

The pencil next to the record's title (**Edit**) opens its fields: label, tag, source, notes, date, place (or **Point on the map**) and properties (**Add a property**, **Remove**). **Save** writes the correction into the DataLake.

- **Also in the graph**, when the row has a copy, carries the correction over to that copy.
- Under a corrected field, the record keeps its original value: "Original: … · corrected on …".
- **Ctrl+Z** undoes a correction.
- A row written by a plugin is flagged: the plugin's next import will replace the correction.

---

## Emptying the DataLake

The bin icon at the top of the panel, **Empty the DataLake**, deletes all its elements and links, after confirmation. It is irreversible; the graph and its copies stay. To delete only some rows, use a query (**Delete from the DataLake**).

Before deleting a dossier that has a DataLake, the home page offers to export it (ZIP, or encrypted ZIP).

---

## Backup, encryption, recovery

- A dossier's ZIP export contains its DataLake. The DataLake can also be exported alone, or as Parquet tables for DuckDB, pandas or Polars: see [Export]({{< relref "../import-export/export" >}}).
- With [at-rest encryption]({{< relref "encryption" >}}), the DataLake is encrypted with the dossier.
- If the DataLake's data cannot be read, the panel says so and offers **Try to recover the DataLake** (see [Data storage]({{< relref "../reference/data-storage" >}})).

---

## Limits

| What | Limit |
|---|---|
| Elements copied per addition to the graph | 500 |
| Points drawn one by one on the canvas | 4,000 in view, then density cells |
| Linked elements listed in a record | 200 |
| Timeline list | 2,000 rows |
| Temporal navigator window | 20,000 elements |
| Tags shown at once | 8 |
| Matrix pages | 200 rows |

Import, indexing and query times, disk space: see [Performance]({{< relref "../reference/performance" >}}).

**See also**: [Import]({{< relref "../import-export/import" >}}), [Shared DataLakes]({{< relref "referentials" >}}), [Query reference]({{< relref "queries/reference" >}})

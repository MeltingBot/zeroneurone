---
title: "Shared DataLakes"
weight: 17
---

# Shared DataLakes

A **shared DataLake** is a DataLake common to every dossier in this browser: a subscriber directory, a company register or a list of antennas, imported once and consulted from each investigation. A [dossier's DataLake]({{< relref "datalake" >}}) stays with that dossier; a shared DataLake belongs to none.

A dossier does not contain the rows of the shared DataLake. It keeps **copies** of them: the rows added to its graph.

{{< hint info >}}
Like a dossier's DataLake, a shared DataLake stays in this browser: it is not sent to collaborators, and another computer cannot see it. To pass it on, export it as an archive.
{{< /hint >}}

The examples on this page use three fictitious shared DataLakes: a directory of 21,000 subscribers, a register of 6,000 companies and 1,800 radio sites. The screenshots show the French interface.

---

## Create a shared DataLake

1. On the home page, open the **DataLakes** tab (or the **Shared DataLakes** button of the presentation).
2. Click **New DataLake**, type its name, then click the file upload icon.
3. Choose the file (CSV, TSV, TXT, JSON, NDJSON, XLSX, ODS, Parquet) and set the mapping as for an [import into the DataLake]({{< relref "../import-export/import" >}}).

In the mapping, map the column that identifies each row (number, company id, site code) to **Identifier**. A re-import then recognises the rows already there instead of adding them twice, and a merge can match two shared DataLakes by their id.

If you close the mapping without importing, nothing is created.

DataLakes need the NeuroneDB storage: when the browser refuses it (Safari or Firefox private browsing, for instance), the **DataLakes** tab does not appear. See [Data storage]({{< relref "../reference/data-storage" >}}).

---

## The DataLakes tab

{{< screenshot "shared-datalakes-tab.webp" "The DataLakes tab of the home page and the menu of a card" >}}

One card per shared DataLake, with its number of elements, links, and dossiers that hold copies of it. The search reads the name; sorting is by **Name** or by creation date (**Created**). The tab's address (`?tab=datalakes`) can be bookmarked.

A click on the card opens the shared DataLake's page. Its **⋯** menu offers:

- **Rename**;
- **Re-import**: adds a file to the shared DataLake (see below);
- **Export** and **Delete** (see [Export, import, delete](#export-import-delete));
- **Merge into another shared DataLake** (greyed out while there is only one; see [Merge](#merge));
- **Hide in discreet mode** (see [Discreet mode](#discreet-mode)).

### Re-import

A re-import goes through the same mapping as the creation. Use it to add a file of the same kind (the 4G sites after the 2G sites) or an update.

When a column is mapped to **Identifier**, a checkbox appears: **Replace the elements already present (same id)**.

- Unchecked (the default), a row whose id already exists is left as it is.
- Checked, it is rewritten from the file.

Either way, the corrections already made to the rows are kept.

---

## A shared DataLake's page

{{< screenshot "shared-datalake-page.webp" "A shared DataLake's page: the table and the Detail tab" >}}

At the top of the page:

- the **title**, edited in place (**Enter** or a click elsewhere to confirm, **Escape** to cancel);
- in the middle, the **Graph**, **Map** and **Table** views (table by default; the choice is kept on this device);
- on the right, the **Re-import**, **Export**, **Merge into another shared DataLake**, **Delete** and **Manage tags** icons.

**Back to DataLakes** (the arrow on the left) returns to the home tab.

### Table

One row per element: label, tag, then every property. The full text of a long value shows on hover.

- The table scrolls in one piece, even for hundreds of thousands of rows: it reads them as you go, page by page. **Rows per page** sets the size of these pages (50, 100, 250 or 500). A marker tells where you are ("Page 2 / 5 · rows 101–130"), and an arrow goes back to the top.
- The **Columns** button chooses the columns shown (the label always stays). Dragging a header moves the column, dragging its edge resizes it, a double click on the edge fits it to its content. With the keyboard: **Alt + arrows** on a header to move it; arrows on an edge for the width, **Enter** to fit it. These settings are kept with the shared DataLake.
- A click on a row opens its record in the **Detail** tab. With the keyboard, **↑** and **↓** move from row to row, **Enter** opens the row.
- Dates with a time show in local time. A date without a time (`19/11/1987`) stays a day, the same in every time zone. The raw value is in the tooltip.

### Map and graph

{{< screenshot "shared-datalake-map.webp" "Map view: 1,800 radio sites coloured by tag" >}}

The **Map** shows the rows that have a location: one by one when they are few, as density beyond, coloured by tag. Hovering gives the label, a click opens the record. Points on top of each other open their list first. The **Map** icon is greyed out ("No location") while no row has a location.

The **Graph** draws the rows and their links like the canvas of a dossier's DataLake, read-only. The bar at the top left chooses the layout (**Grid**, **Geographic**, **Links**, **Islands**, depending on the data) and the tags. **Shift + drag** lists the rows in a rectangle. The **Graph** icon is greyed out while the shared DataLake is empty.

The open record follows from one view to the next: the map and the graph centre on its row, the table pins it under the headers.

### Search and filter

- The **search** above the table reads the same fields as a dossier's search, most relevant rows first.
- The **tags** of the **Detail** tab filter the table, the map and the graph (see below).
- The **Query** tab (`</>` icon) is a dossier's [query]({{< relref "features/queries/reference" >}}) panel, in guided, visual and text modes, aimed at this shared DataLake. The table, the map and the graph then show only the rows found. Beyond 200,000 results, a triangle flags partial results. **Clear** returns to all rows.

A query replaces the search and the tags: typing a search or choosing a tag ends it. A dossier's own actions (saved queries, adding to the graph) are not there.

### Detail tab

The right panel is resized by dragging its left edge and folds into an icon bar. The **Detail** tab shows the counters (elements, links, dossiers), then:

- **Info**: creation date, date of the last import or merge, size on disk, date of the statistics (with the **Recompute** button), and the storage: **Encrypted (AES-256)** or **Compressed, not encrypted**.
- **Tags**: one bar per tag, sized by its number of rows (the thirty largest). A click on a bar limits the views to that tag; several tags add up, eight at most; a second click removes it. The dot before the name gives the tag's colour: a click on it opens that tag in **Manage tags** to change it (the colour applies to every dossier).
- **Properties**: for each property, the share of rows where it is filled in (**%**) and the number of distinct values (**#**, preceded by "≥" beyond 10,000). A magnifier marks the properties the search reads.
- **Dossiers**: the dossiers that hold copies, with their number. A click opens the dossier.

The statistics (tags and properties) are computed at import and kept with the shared DataLake: the page shows at once. After any change to the rows (correction, deletion, writing by a plugin), they are marked **Out of date** (triangle next to their date) until you click **Recompute**, which reads the whole shared DataLake again.

If the shared DataLake's base cannot be read on this device, the page offers **Try to recover the DataLake** instead of the table.

---

## From a dossier

{{< screenshot "shared-datalake-dossier-menu.webp" "In a dossier, the DataLake button lists the dossier's DataLake and the shared DataLakes" >}}

As soon as a shared DataLake exists, the **DataLake** button of the tab bar opens a menu: **Dossier's DataLake** (if the dossier has one), then the shared DataLakes by name. The button then shows the name of the open DataLake.

A shared DataLake is then used like the [dossier's DataLake]({{< relref "datalake" >}}): canvas, map, timeline, matrix, search and queries.

- **Add to graph** copies the chosen rows into the dossier's graph. A copy carries the `DataLakeRef` property, which names its shared DataLake.
- **Edit** (a row's record) or **Edit the elements found** (after a query) corrects the shared DataLake, for every dossier. If the dossier holds a copy of these rows, the **Also in the graph** checkbox corrects the copy too; it is unchecked by default.
- Deleting rows or emptying a shared DataLake is not possible from a dossier: other dossiers may hold copies.

---

## Copies to realign

When a dossier opens, ZeroNeurone compares its copies with the rows of their shared DataLake. If rows have changed (a correction from another dossier, a re-import, an imported archive), a notice says so: "1 copy differs from its shared DataLake". **View** opens the **Copies to realign** window.

{{< screenshot "shared-datalake-realign.webp" "A row of the directory corrected from another dossier" 640 >}}

- For each copy, the fields that differ: the **Copy** value, the **Shared DataLake** value, and the dossier the correction came from ("Corrected from…").
- Nothing is checked at first: a copy edited by hand in the graph shows up too, and realigning it would erase that edit. **All** checks every copy.
- **Realign** replaces the fields of the checked copies with those of the shared DataLake. **Ctrl+Z** undoes it.
- **Ignore** keeps the checked copies as they are: they are no longer flagged while their row does not change.
- Copies whose row is no longer in the shared DataLake are counted apart.

The dossier the correction came from may show the notice itself: that happens when the **Also in the graph** checkbox was not checked.

---

## Merge

**Merge into another shared DataLake** takes the rows and links of one shared DataLake into another.

{{< screenshot "shared-datalake-merge.webp" "Merging the company register" 360 >}}

- **Into**: the destination shared DataLake.
- **Match by**: **Id**, **Label and tag**, or a property. A row that matches one in the destination completes it: only the fields and properties it lacks are added. The other rows are copied.
- The window counts the matched rows and links. When the value is held by several rows of the destination, the source row is copied without matching; these cases are counted apart.
- The **Delete “…” after the merge** checkbox only appears when no dossier holds a copy of the source. Otherwise the source is kept, and the window names the dossiers that use it: their copies stay attached to it.

---

## Export, import, delete

From a card's menu, or from the page's icons:

- **Export** produces an archive of the shared DataLake (its rows and their links), compressed (`.zip`) or encrypted with a password (`.znzip`).
- **Import** (button at the top of the **DataLakes** tab) reads a `.zip` or `.znzip` archive and recreates the shared DataLake in this browser, with the same identifier: the dossiers' copies find it. An encrypted archive asks for its password. If this shared DataLake is already there, ZeroNeurone offers to **Replace** its rows; the copies are checked the next time each dossier opens.
- **Delete** lists the dossiers that hold copies and offers to **Export** first. The copies stay in the graphs, without their shared DataLake.

The two kinds of archive do not mix. A shared DataLake's archive is not imported as a dossier: ZeroNeurone refuses it and points to the **DataLakes** tab. A dossier's DataLake archive is refused by the **DataLakes** tab: import it from its dossier.

### Dossier exported with copies

A dossier's ZIP export contains its copies and the names of the shared DataLakes they come from, not the shared DataLakes themselves. When it is imported into another browser, a warning names the missing shared DataLakes. The copies are kept; import the shared DataLake's archive to link them again.

---

## Discreet mode

A shared DataLake is hidden like a dossier: **⋯** menu of its card, **Hide in discreet mode**. While the header's **Discreet mode** is on, its card becomes a grey bar ("Hidden DataLake"), the search does not find it, and the merge window names it "Hidden DataLake". Its page still opens from the card. See [Discreet mode]({{< relref "../getting-started/first-investigation#discreet-mode" >}}).

---

## Several tabs

A shared DataLake can be open in several browser tabs at once. While its page is shown, that tab keeps it open; elsewhere, a tab releases it 5 seconds after its last read, or as soon as it goes to the background, and reopens it by itself afterwards.

Deleting it, replacing its rows and changing the encryption require that no other tab uses it. If ZeroNeurone refuses for that reason ("open in another tab"), close the other ZeroNeurone tabs and try again: nothing was changed.

When [at-rest encryption]({{< relref "encryption" >}}) is on, shared DataLakes are encrypted like dossiers.

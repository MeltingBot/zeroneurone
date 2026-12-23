---
title: "Matrix View"
weight: 8
---

# Matrix View

The matrix shows the dossier's elements, or its links, in a table you sort, filter and edit like a spreadsheet.

{{< screenshot "matrix-view.webp" "Elements table, Marc Delmas selected" >}}

## Opening the matrix

| Method | Action |
|--------|--------|
| Key **4** | Switches to the matrix |
| View bar | **Matrix** button |

---

## Elements and links

The **Elements / Links** switch at the start of the toolbar changes the rows of the table. Each table keeps its sort, filters and columns when you switch between them.

### Elements table

One row per element of the active tab, leaving out hidden elements, groups and annotations.

| Column | Content |
|--------|---------|
| **Name** | Element name |
| **Type** | First tag |
| **Conf.** | Confidence (0 to 100%); with the [Europol / Admiralty model]({{< relref "evaluation" >}}), the column becomes **Grade** and shows the grading (`B2`) |
| **Source** | Sources of the element; a web page, an attached document or an extension opens with a click |
| *Properties* | One column per property used in the dossier |

A property present several times on an element (after a merge, for instance) shows all its values in the same cell.

### Links table

{{< screenshot "matrix-links.webp" "Links table: 23 links, sorted by label" >}}

One row per link whose two ends are shown. Columns: **Label**, **From**, **To**, **Start date**, **End date**, **Direction**, then Type, Conf., Source and one column per link property.

Label, type, confidence, source and properties are edited as for elements; ends, dates and direction are edited on the canvas. Querying from a cell and **All views** apply to elements only.

### Dimmed rows and selection

A row is dimmed when the element is dimmed in the other views (filter, query, focus); a link is dimmed when one of its ends is. The selection is shared with the canvas, the map and the timeline.

---

## Sorting and filtering

{{< screenshot "matrix-filter.webp" "\"Personne\" filter on the Type column: 4 elements out of 19" 1020 >}}

- **Sort**: click a header, click again to reverse. Sorting follows the real value: numbers by value, dates in chronological order, the rest as text.
- **Filter**: type in the **Filter...** row under the headers. The filter looks for the text as displayed, anywhere in the cell, ignoring case. Several filters add up (all conditions at once).
- The toolbar counter gives the rows kept out of the total ("4/19 elements") and the number of properties.

### Applying the filters to the other views

Column filters only apply to the matrix. The **All views** button, shown as soon as a filter is filled in, turns them into a [ZNQuery query]({{< relref "queries" >}}) applied as a filter: the canvas, the map, the timeline and [link suggestions]({{< relref "link-suggestions" >}}) then keep the same elements. The query switches to canvas output if it was set to another output.

- A "flagra" filter on the *Investigation type* column becomes `"Investigation type" CONTAINS "flagra"`, ignoring case.
- If a query already filters the views, the column filters are added to it (`AND`).
- Column filters stay in place; the button is greyed out while the query contains them.
- A column with no equivalent query blocks the button (its tooltip names it): confidence or grading, date or yes/no property, filter on "—", property named after a reserved field (`source`, `date`…).
- On the *Type* column, the query searches all the element's tags, not just the first one.

To also keep what is linked to the elements found, edit the query afterwards: `WITHIN 2 HOPS OF ("Investigation type" CONTAINS "flagra")`.

---

## Columns

{{< screenshot "matrix-columns.webp" "Showing or hiding columns" 540 >}}

| Gesture | Effect |
|---------|--------|
| **Show/hide columns** button | One checkbox per column, plus **All / None** |
| Drag a header's handle (⠿) | Changes the column order |
| Drag a header's right edge | Changes the width (48 px minimum) |
| Pin of the **Name** column | The Name column (Label for links) is frozen by default: it stays visible when scrolling sideways. **Unfreeze column** releases it, **Freeze column** freezes it again |

The **Reset view** button (circular arrow) restores sorting by name, every column in its original order, the widths, the frozen column, and clears the filters.

---

## Context menu

{{< screenshot "matrix-context.webp" "Right-click on a cell" 510 >}}

Right-click a cell:

| Entry | Effect |
|-------|--------|
| **Query this value** | Writes and runs the [ZNQuery query]({{< relref "queries" >}}) `column = "value"` (exact value, ignoring case), applied to every view, and opens its panel. Missing on an empty cell and on columns with no equivalent query |
| **Copy cell** | The cell's text |
| **Copy row** | The whole row, as tab-separated text |
| **Copy selection (N)** | The selected rows, headers included (when several rows are selected) |

---

## Editing in the table

**Double-click** a cell to edit it.

| Key | Effect |
|-----|--------|
| **Enter** | Saves |
| **Esc** | Cancels |
| **Tab** / **Shift+Tab** | Saves and moves to the next / previous column (stops at the last one) |
| **↑ / ↓** | Saves and moves to the row above / below |
| Click elsewhere | Saves |

Values are read according to the property type:

- **Number**: a decimal comma is accepted (`12,5`).
- **Yes/no**: `oui`, `vrai`, `yes`, `true`, `1` or `✓` give yes; anything else gives no.
- **Date**: `YYYY-MM-DD`; **date and time**: `YYYY-MM-DD HH:mm`, in the source time zone. A zone written in the text (`Z`, `+02:00`) is honoured. See [Dates and time zones]({{< relref "dates-timezones" >}}).
- **Confidence**: rounded to the nearest ten (`73` becomes 70). With the Europol model, type the grading: `B2`, `b 2`, `B-` or `-2`; empty clears it.
- A value unreadable for the type is ignored: the cell keeps its previous value.

The **Source** column is edited in a multi-line box, one source per line: **Enter** adds a line, **Ctrl+Enter** saves.

Every change is undone with **Ctrl+Z** and redone with **Ctrl+Shift+Z** or **Ctrl+Y**, as in the other views.

{{< hint info >}}
In anonymous mode, names and values are redacted and editing is disabled. The confidence column stays readable.
{{< /hint >}}

---

## Row selection

| Action | Effect |
|--------|--------|
| **Click** | Selects the row |
| **Ctrl+click** | Adds or removes the row |
| **Shift+click** | Selects the range from the last click |
| **Ctrl+C** | Copies the selected rows as tab-separated text, headers included |

---

## Export

{{< screenshot "matrix-export.webp" "The three matrix exports" 730 >}}

The export icon in the toolbar offers:

- **CSV (this table)**: the table shown, elements or links. File name: `dossier-name_matrice_ddMMyyyyHHmmss.csv` (`_matrice-liens_` for links), UTF-8 with BOM for Excel.
- **XLSX workbook** (Excel) or **ODS workbook** (LibreOffice Calc): a `dossier-name_matrice_<timestamp>` file with two sheets, **Elements** and **Links**. Numbers are numbers and dates are dates (displayed time, no time zone), so you can sort and compute in the spreadsheet. In XLSX, the header row is frozen and filterable.

Each export follows its table's column visibility, sort and filters. A links table never opened is exported with all its columns and no filter. A graded property is followed by a "*property* (cotation)" column.

---

## Toolbar

| Control | Function |
|---------|----------|
| **Elements / Links** | Choose the rows of the table |
| Counter | Rows kept / total, number of properties |
| Columns | Show or hide columns |
| Export | CSV of the table, or XLSX / ODS workbook of both tables |
| **All views** | Apply the column filters to the other views |
| Reset view | Default sort, columns and filters |
| Undo / Redo | Last change |
| Anonymous mode (eye) | Redact names and values |

---

## DataLake matrix

In DataLake mode (**DataLake** button in the tab bar), the Matrix view lists the imported elements in pages of 200 rows, with search, query filters and adding to the graph. See [DataLake › Matrix]({{< relref "datalake#matrix" >}}).

---

**See also**: [Elements and links]({{< relref "elements-links" >}}) | [Filters and views]({{< relref "filters-views" >}}) | [Queries]({{< relref "queries" >}})

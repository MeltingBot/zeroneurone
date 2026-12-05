---
title: "Filters and Views"
weight: 3
---

# Filters and Views

Master the complexity of your data with **filters** and save your configurations with **views**.

{{< screenshot "filters-panel.webp" "Filters tab: quick filters, tabs, tags" >}}

{{< screenshot "views-panel.webp" "Views tab: display options and saved views" >}}

## Filters

The **Filters** panel allows you to show or hide elements based on various criteria.


### Filter Types

| Filter | Description |
|--------|-------------|
| **Text search** | Filter by label or notes |
| **Tags** | Include/exclude by tags |
| **Tabs** | In **All**: keep only the elements of the ticked tabs |
| **Confidence** | Minimum confidence threshold (ZeroNeurone model) |
| **Grading** | Accepted source and information codes (Europol and Admiralty models) |
| **Properties** | Elements having a specific property |
| **Hidden elements** | Manage manually hidden elements |
| **Isolated** | Elements without connections |

### Quick Filters

Each quick filter names a set of elements of the view (the open tab, or the whole dossier in **All**): **Isolated**, **No tags**, **No geo**, **No date**, **Low confidence** (or **Reliable sources** with a grading), unresolved **Comments**. Each chip shows its element count.

The three icons right of the title choose what a click does:

| Mode | Effect |
|------|--------|
| **Hide** | Hides these elements |
| **Only these** | Hides all the others |
| **Select** | Selects these elements (to move, tag or merge them…) |

A second click undoes what the chip did, and only that: elements hidden by hand stay hidden.

### Date Properties

The **Date properties** section lists the dossier's date and date-time property keys, with how many elements fill each one. These dates place the elements on the timeline, on the map and in the canvas time cursor.

- **By default**: every date property is checked and counts.
- **Uncheck a chip** (struck through): its dates no longer place the elements on the timeline and the map (for instance the birth date). A second click checks it again. A date property imported later is checked from the start.

A **Dates n/total** badge then appears in the active filters; its cross brings all dates back.

#### Periods

Under the chips, **+ Period** reads two date properties as one period: pick the start and the end ("Start of facts → End of facts"), then confirm. An element that fills both shows as a bar on the timeline and stays active over the whole period on the map and the canvas. If it fills only one, or the end comes before the start, both dates stay points.

Periods are a setting: **Clear all** keeps them.

{{< hint info >}}
An element's **collection date** (when the information was added) dates it in no view and no filter: only its period, its dated events and its date properties count.
{{< /hint >}}

### Combine Filters

Filters are cumulative (logical AND): an element must satisfy **all** active criteria to be displayed.

### Filters and Query

The filters write themselves in [ZNQuery]({{< relref "queries" >}}) in the **Query** panel when it is empty: checking the tag "Person" writes `type = "element" AND tag = "Person"`. The query is shown under the active filters; a click opens it in the Query panel, in text mode. Using the filters teaches the syntax, and their query is a starting point to go further (links, `WITHIN`, operators).

- `type = "element"` comes first: the filters apply to elements, a query also finds links.
- Tags, property, confidence or grading and geolocation have an exact equivalent. The text search (which also reads property names), the period and the tabs filter have none: they stay out of the query, flagged by "Not in the query", and filter the views as before. A tag (or property name) differing only by case, or a property left empty on an element, puts the matching filter out of the query: the query ignores case and does not count an empty value.
- Editing or clearing this query in the Query panel takes it over: the filters it said are unchecked, the query says them now.
- Another query (typed, focus, matrix, view, saved query) is never changed by the filters, which narrow the views beside it. Once that query is cleared, the filters write theirs again.

A query applied on the canvas (**Query** panel) narrows the views on top of the filters: an element is shown when both keep it. The Filters panel header counts these shown elements; when both are active, a line gives each one's share ("Filters 598 · Query 44"). The query appears as a **Query** badge in the active filters; its cross takes the query off the views without clearing it.

**Clear all** takes the filters and the query off the views (the query stays in its panel).

**Select / Deselect** selects the shown elements, or removes them from the selection when they are all selected already. The Query panel button does the same and stays in sync.

### Dim or Hide

By default, elements outside the filters are **dimmed**. The **Hide** button of the "Active filters" box removes them from every view (canvas, timeline, map, matrix), links included. This choice is not kept from one session to the next, unless saved in a view.

### Hide Manually

Right-click on an element → **Hide** to temporarily remove it from the canvas without deleting it.

Right-click → **Show only selection** (or **Show only** on the canvas background) hides everything else. The groups holding the selection stay visible, as do the members of a selected group.

Hidden elements are listed at the top of the **Filters** panel, under the counter: the eye of a row shows one again, **Show all** shows them all. Right-clicking the canvas background also offers **Show hidden (N)**.

---

## Saved Views

A **view** captures the current state of your workspace:

- Active filters, including the date properties kept and the periods
- The dim / hide choice
- The query applied (Query panel)
- Viewport position (zoom, pan); on the map, its framing: centre, zoom, tilt and rotation
- Hidden elements
- (Optional) Element positions

A view saved before ZeroNeurone 2.71 changes neither the dim / hide choice nor the current query.

### Save a View

1. Configure your filters and viewport
2. **Views** panel → **Save view**
3. Give the view a name


### Save Options

| Option | Description |
|--------|-------------|
| **Include positions** | Also saves each element's position on the canvas (not offered on the map) |

### Load a View

Click on a saved view to load it instantly.


### Use Cases

- **"Main actors" view**: Filter on people, confidence > 70%
- **"Q1 Timeline" view**: Elements from January to March
- **"Presentation" view**: Positions arranged for a meeting

---

## Focus Mode

Right-click an element ▸ **Focus mode**, then the depth, to isolate the element and its neighborhood:

| Level | Display |
|-------|---------|
| **Direct neighbors** | Element + linked elements |
| **2-link neighbors** | + neighbors of neighbors |
| **3-link neighbors** | Extended neighborhood |

With several elements selected, focus applies to the whole selection: the neighborhood of each, combined.

Focus writes and runs the matching [ZNQuery query]({{< relref "queries" >}}), for instance `WITHIN 2 HOPS OF label = "John Smith"`, and opens its panel: you can edit it, save it or keep it in a view. The element is designated by its label, or by its id (`_id = "…"`) when another element bears the same label. In a tab, only its members are kept.

To leave focus, clear the query in the ZNQuery panel.

---

## Canvas Display

The **Views** panel also controls general display:

### Display Options

| Option | Description |
|--------|-------------|
| **Link labels** | Show/hide labels |
| **Confidence / grading indicator** | Badge with the confidence (`70%`) or the grading (`B2`) depending on the [evaluation model]({{< relref "evaluation" >}}) |
| **Tags** | Tag display mode |
| **Property badges** | Properties displayed on nodes |
| **Element size by number of links** | Highly linked elements are drawn larger (see [Graph analysis]({{< relref "graph-analysis" >}})) |


### Link Style

| Option | Values |
|--------|--------|
| **Anchor** | Auto, center, edges |
| **Curve** | Straight, curved, orthogonal |
| **Multiple links** | Separate, single, one per direction |
| **Show** | Dates, jumps at crossings (right angles only), attached files |

Each option is an icon; its name shows on hover.

**Multiple links** sets how several links between the same two elements are drawn, as Analyst's Notebook's connection multiplicity. **Separate** (default) draws each link. **Single** merges them into one line, whatever their direction; **One per direction** draws one per direction. The merged line carries the arrows of its links, without a label: on hover, the list of its links shows, each label behind the colour of its link. A click selects it with all its links (bulk edit, deletion). In both modes, the links leaving the same side of an element also start from one point: a single line comes out of the element, then branches off to each end. The links stay apart in the dossier: only the display changes, as do the SVG and PDF exports. Paper has no hover: in these exports, the merged line carries the list of its labels, each behind the colour of its link.

**Show** gathers what the lines carry; each button turns on or off with a click.

**Jumps**, with the orthogonal curve: where a horizontal segment crosses the vertical segment of another link, it jumps over it with a small arc. None where a link only touches the other, nor right next to a corner. Off by default; kept in the SVG and PDF exports and in the interactive report.

**Dates** writes the period of the relation under each link's label: `Mar 12, 2019 → Jan 05, 2020`, at the precision entered (year, month, day, time) and behind `~` when approximate. An unknown bound reads `…` (`Mar 12, 2019 → …` for a relation still going on). An undated link shows nothing. The dates are hidden in anonymous mode, in a redacted export and on a line merging several links. Off by default; kept in the SVG and PDF exports and in the interactive report.

**Files** shows under a link's label a paperclip and the number of [files attached]({{< relref "attachments" >}}) to that link. On by default; kept in the interactive report.

### Dossier options (shared)

The settings above only apply to your device. Those marked with a small people icon are stored with the dossier: in a shared session, changing them changes them for every collaborator, and they apply to the exports.

| Option | Description |
|--------|-------------|
| **Blur media on open** | See [Attachments]({{< relref "attachments" >}}) |
| **Show legend** | Shows the dossier legend on the canvas, on the map and in the exports |
| **Arrow and labels → arrow** (Links) | Hand-drawn links get an arrow towards the target (see [Elements and links]({{< relref "elements-links" >}})) |
| **Arrow and labels → wrap** (Links) | Link labels wrap past the number of characters given |

**Legend** — its entries are edited in the **Legend** section of the dossier detail. Each entry ties a visual to a meaning: an element colour and/or shape (a red circle = suspect, or every red one), the colour of a map zone, a link colour and/or style. The visuals used in the dossier are offered; when a tag family sets that visual, the entry takes the tag's name (the tags icon adds them all). On the canvas and on the map, the box can be moved and only shows the named entries. It is kept in the PNG export where it sits, drawn under the graph in the SVG and PDF exports, and under the graph image in the synthesis report; the map SVG exports draw it under the map.


---

**See also**: [Graph analysis]({{< relref "graph-analysis" >}})

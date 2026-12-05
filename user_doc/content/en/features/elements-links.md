---
title: "Elements and Links"
weight: 1
---

# Elements and Links

**Elements** and **links** are the fundamental building blocks of your analysis in ZeroNeurone.

{{< screenshot "element-detail.webp" "Element detail: identity, notes, tags" >}}

{{< screenshot "link-detail.webp" "Link detail: linked elements, label, direction" >}}

## Elements

An element represents any concept: person, place, organization, object, event, document...

### Create an Element

**Double-click** on the canvas to create a new element at that location.


### Element Properties

| Property | Description |
|----------|-------------|
| **Label** | Name displayed on the canvas. If another element already has this name, a warning is shown; **Show** centers the view on it (repeated clicks: next duplicate). The target button, right of the label, centers the view on the element itself (canvas, map or timeline) |
| **Notes** | Free-form description, long text |
| **Tags** | Labels for categorization |
| **Confidence / grading** | Certainty level (0-100%) or Europol / Admiralty grading, depending on the dossier's [evaluation model]({{< relref "evaluation" >}}) |
| **Source** | Information origin, with clickable links ([see below](#links-in-the-source)) |
| **Date** | Associated date (for timeline) |
| **Geolocation** | Coordinates (for map) |
| **Properties** | Custom fields (key/value) |

### Links in the Source

The **Source** field fits on one line: several sources are separated by "; " (a semicolon followed by a space). **Enter** adds no line, and text pasted on several lines is joined with " ; ". The field grows with its content. It accepts Markdown links `[label](target)`:

```text
[Exhibit 12](asset:3fa1c2d9) ; [Article](https://example.com/a)
```

Sources entered on several lines before this change, or brought in by an import, are converted when the dossier opens (unless it is closed or read-only). i2 Analyst's Notebook, among others, refuses a source holding a line break.

| Target | On click |
|--------|----------|
| `https://…` | Opens the page in a new tab; an address written alone (without `[label]`) is a link too |
| `asset:` + start of the file's SHA-256 fingerprint (at least 8 characters) | Opens the preview of the dossier's attached file |

Outside editing, only the labels are shown, one source per line; beyond three, **+N more** expands the list. Click next to a link to edit the raw text. A file missing from the dossier is shown greyed out. Other targets stay text. Some extensions add their own links.

In the matrix, the timeline, reports and ANX and Obsidian exports, links are replaced by their label (web links stay links in reports and Obsidian), and sources fit on one line. CSV and JSON exports keep the text as is.

### Visual Appearance

Customize the appearance of each element:

| Option | Values |
|--------|--------|
| **Color** | Palette of 12 colors |
| **Shape** | Circle, square, diamond, hexagon |
| **Size** | Small, medium, large |
| **Text size** | XS (8px), S (12px), M (14px), L (18px), XL (22px) |
| **Border** | Colour, style, width 1, 2, 3, 4 or 8 px |

Select an element to show its resize handles. Hold **Alt (⌥)** while dragging a handle to **keep the aspect ratio**.

### Position Lock

Prevent accidental moves by locking an element's position.

**Lock/Unlock:**
- **Context menu** (right-click) → Lock/Unlock position
- **Detail panel** → Appearance section → Lock button

**Behavior:**
- A locked element cannot be moved
- With multi-selection, lock/unlock applies to all selected elements
- When moving a group, locked elements stay in place

### Events

Elements can have associated **events**, each with a date, description, and optionally a geolocation (point or polygon zone).

The city to the right of the time shows its zone: click it to type a time in the source's zone. See [Dates and Time Zones]({{< relref "dates-timezones" >}}).

### Extract an Event to Element

Turn an event into a standalone element on the canvas:

1. Hover over the event in the detail panel
2. Click the **↗** icon (Extract to element)
3. A new element is created with the event name, linked to the source element
4. Event dates are carried by the **link** (the temporal relationship)

This operation is undoable with **Ctrl+Z**.

---

## Links

A link represents a relationship between two elements. Links are **first-class citizens**: they have their own metadata, not just a line between two points.

### Create a Link

1. **Drag** from one element to another element
2. The link is created with a default label

For two elements far apart: select them, then right-click → **Connect**. The link goes from the element under the menu (from the background or the lasso frame: from the first selected) to the other.


### Create a Linked Element

**Drag** from an element to empty space to simultaneously create a new element and the link connecting them.

### Link a Whole Selection

With several elements selected, **drag a link from one of them** to another element: every selected element is linked to the target. A single **Ctrl+Z** undoes all the links created.

To spot missing links, see also [link suggestions]({{< relref "link-suggestions" >}}).


### Link Properties

| Property | Description |
|----------|-------------|
| **Label** | Relationship type (e.g., "knows", "works for") |
| **Notes** | Detailed description |
| **Confidence / grading** | Depending on the dossier's [evaluation model]({{< relref "evaluation" >}}) |
| **Source** | Information origin |
| **Period** | Start and end date, with the source's time zone if needed ([Dates and Time Zones]({{< relref "dates-timezones" >}})) |
| **Directed** | Arrow indicating direction |
| **Properties** | Custom fields |

Right-click a link:

- **Reverse direction**: the arrow turns round, as with the Direction setting of the Detail panel. The link's source and target stay the same. The entry only shows on a one-arrow link
- **Select both ends**: selects the two linked elements

To give a hand-drawn link (drag from one element to another, linked element) an arrow towards the target from the start, turn on the arrow of the **Arrow and labels** group (Links) in the **Views** panel ([Canvas display]({{< relref "filters-views" >}}) section). Accepted suggestions, imports and plugins ignore it.

To make long labels wrap, turn on wrapping in the same place, then set the number of characters per line (20 by default, from 5 to 200). Lines break at spaces: a word longer than the width stays whole. It applies to every link of the dossier, on the canvas and in the SVG, PNG and interactive report exports.

### Link Appearance

| Option | Values |
|--------|--------|
| **Color** | Color palette |
| **Style** | Solid, dotted, dashed |
| **Thickness** | 1, 2, 3, 4 or 8 px |
| **Text size** | XS (8px), S (12px), M (14px), L (18px), XL (22px) |

### Right-angle route

With the **orthogonal** curve (View panel, Link style), a selected link carries a handle on each of its segments.

| Gesture | Effect |
|---------|--------|
| Drag a handle | Moves the segment, corners stay square |
| Drag the handle of a segment attached to an element | Adds a step: the end against the element stays put |
| Double-click a handle | Cuts the segment in two, each half moves on its own |
| Line two segments up again | They join (snapping near the alignment) |

The corners stay in place on the canvas when an element moves: only the segments touching it follow. When both elements of the link move together by the same amount (selection dragged, arrow keys, group moved), the whole route follows; during a drag, it joins the link on release. The first hand-drawn route pins the sides the link leaves and reaches, which auto anchoring no longer changes. **Reset route** (right-click on the link) goes back to the automatic route. Every change undoes with Ctrl+Z.

An automatic layout (**Arrange**) moves the two ends of a link apart by different amounts: it clears the drawn routes it breaks, and Ctrl+Z brings them back with the positions. To clear the routes of several links at once, select them (or their elements), right-click, **Reset routes**.

The drawn route shows in the SVG, PDF and interactive report exports. On a large graph drawn in simplified view, links stay straight.

### Bend points (free angles)

With the **straight** curve, a selected link can be bent at any angle, as in i2 Analyst's Notebook. A small round handle marks the middle of each segment, a square handle each bend point.

| Gesture | Effect |
|---------|--------|
| Drag the round handle | Adds a bend point there |
| Drag a bend point | Moves it; it snaps level or plumb with a neighbouring point |
| Double-click a bend point | Removes it |

As with right angles: the points stay in place when one element moves and follow when both move together, the first point pins the sides the link leaves and reaches, **Reset route** goes back to a straight line, Ctrl+Z undoes. The points show in the SVG, PDF and interactive report exports. They are kept apart from the right-angle route: switching the curve does not lose them.


---

## Multiple Selection

### Selection Rectangle

Click-drag on the canvas background to draw a selection rectangle.

### Add to Selection

**Ctrl+click** to add or remove an element from the selection.

Right-click → **Select neighbors**: adds to the selection the elements joined by a shown link (filters, hidden elements and the active tab taken into account).

### Selection Menu

Right-clicking an element of the selection, the lasso frame or the background opens the same menu, acting on the whole selection: **Focus mode**, **Analyze**, **Organize** (group, add to group, merge, lock), **Tabs**, **Hide**, **Show only**. On an element outside the selection, the menu acts on it alone.

### Select Links

| Action | Result |
|--------|--------|
| **Shift+click** or **Ctrl+click** a link | Adds the link to the selection, or removes it |
| **Ctrl+Shift+A** | Selects all shown links |
| Right-click the selection → **Select their links** | Replaces the element selection with the links touching them |
| Right-click the background, nothing selected → **Select all links** | Same as Ctrl+Shift+A |

Shown links take filters, hidden elements and the active tab into account.

### Selection Across Views

If the selection changed in another view (map, timeline, matrix), the canvas centers on it when you come back: zoom 1 at most, several elements framed together. An unchanged selection keeps your position. The map already zooms on the selection when opened.

### Batch Operations

With multiple elements selected:

- Apply tags to all
- Change color/shape of all
- Change text size of all
- Delete all
- Move as a group
- Align elements
- Distribute elements

With several links selected, the **Bulk edit** panel changes at once the **label**, direction, style, thickness, color, tags, properties and confidence. If the links don't all share the same label, the field shows "Multiple values"; leaving it empty changes nothing.

Each bulk edit is undone with a single **Ctrl+Z**.

### Copy / Paste

**Ctrl+C** copies the selected elements (and the links between them), **Ctrl+V** pastes them (fresh ids, positioned under the cursor). Copy/cut/paste is also available from the context menu.

Paste works **across dossiers**: copy in one case, open another case, paste. The clipboard is kept in memory only (nothing written to disk, cleared on reload). On a cross-dossier paste, **attachments** are not copied over (they stay tied to their original dossier).

### Alignment and Distribution

When 2 or more elements are selected, an **Align** button appears in the canvas toolbar.

| Action | Description |
|--------|-------------|
| **Left** | Aligns all elements to the leftmost X position |
| **Center H** | Aligns to the average X position |
| **Right** | Aligns to the rightmost X position |
| **Top** | Aligns to the topmost Y position |
| **Center V** | Aligns to the average Y position |
| **Bottom** | Aligns to the bottommost Y position |
| **Distribute H** | Evenly spaces along the horizontal axis (3+ elements) |
| **Distribute V** | Evenly spaces along the vertical axis (3+ elements) |

#### Reference Object

By default, alignment uses the extreme or average positions of the group. You can choose a **reference object** from the dropdown menu: all other elements will align to its position.

The last individually clicked element (before or during the selection) is suggested as the reference. You can also change the reference directly in the menu.

This operation can be undone with **Ctrl+Z**.


---

## Groups

Organize your elements into visual **groups**.

### Create a Group

1. Select multiple elements
2. Right-click → **Organize** → **Group**

After a lasso selection (Shift + drag), right-click on the selection frame.

The group appears as a frame containing its members, where they stand. Groups and elements already in a group are left out. Its colour (Detail panel, **Appearance**) lightly tints its background, on the canvas as in the exports.

For scattered elements, **Group and gather** (same menu) first packs them in a grid around the centre of their spread, in reading order, so the group stays compact. **Group** moves nothing. A group already made is tightened with **Gather members** (below).


### Manipulate a Group

- **Click on the group**: selects the entire group
- **Double-click**: enter the group to edit members
- **Add to group**: select the group and the elements to put in it, then right-click → **Add to group** (under **Organize**). The elements are laid out inside the frame, under the current members, and the frame grows to hold them. Elements already in another group are left out
- **Right-click a member → Remove from group**: the element leaves the group and stays where it is
- **Right-click → Gather members**: packs the members in a grid at the group's top left, in reading order (top to bottom, then left to right), and fits the frame. Useful when the members were scattered over the canvas. Only **Ctrl+Z** brings back where they were, as long as the session history lasts (it is lost when the page reloads or the dossier closes)

---

## Merge Elements

Combine several elements into one when they represent the same concept.

### Procedure

1. Select **2 elements or more** (Ctrl+click, lasso, or **Find similar**)
2. Right-click → **Merge**
3. Choose which element to keep (its label and appearance will be preserved). Beyond 2, the list shows each one's link count; the most linked is offered by default
4. In **Keep**, untick the tags and property values to leave out
5. Confirm the merge

**Keep** shows the elements side by side, the kept one first: a row for the tags, then one per property, with a checkbox per value. Everything is ticked at first. A tag or value several elements share is ticked or unticked everywhere at once. Properties whose values differ from one element to another are flagged with an icon. The checkbox heading a column keeps or leaves out all that element brings.

Before you confirm, the window warns about the notes that will be put end to end and, when keys keep several values, the number of properties after the merge. A single **Ctrl+Z** undoes the whole merge; **Ctrl+Shift+Z** redoes it with the same choices.

### What Gets Merged

| Data | Behavior |
|------|----------|
| **Tags** | Those left ticked in **Keep** (all by default) |
| **Properties** | The values left ticked in **Keep** (all by default, duplicates avoided) |
| **Events** | Union (deduplicated by identifier) |
| **Notes** | Concatenated (separated by ---) |
| **Attachments** | Union |
| **Confidence** | Highest value |
| **Grading** | The kept element's, otherwise the other element's |
| **Source** | Combined if different, one per line |
| **Links** | All transferred to the kept element |

### Duplicate Link Handling

Links to a same third element are all kept: several links in parallel may be as many distinct facts (one transfer, one call each). Only a link brought by the merged element that says exactly the same as one of the kept element (same direction, label, dates and properties) is merged with it: their tags are joined, their notes put end to end when they differ.

Direct links between the two merged elements are removed.

---

**See also**: [Tags and properties]({{< relref "tags-properties" >}})

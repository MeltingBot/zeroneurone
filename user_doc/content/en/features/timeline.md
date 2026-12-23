---
title: "Timeline"
weight: 6
---

# Timeline

The timeline lays out in time everything dated in the dossier: element events, dated relationships, date properties.

{{< screenshot "timeline-view.webp" "Timeline in scatter mode, the meeting selected" >}}

## Opening the timeline

| Method | Action |
|--------|--------|
| Key **3** | Switches to the timeline |
| View bar | **Timeline** button |

If the dossier holds no date, the view shows "No temporal data".

Timeline settings (mode, grouping, lanes, the Density, Activity, Causality, Added and Positions buttons) are kept while you switch between views, and reset when the dossier is closed. [Saved views]({{< relref "filters-views" >}}) do not store them.

---

## What shows up

| Source | Drawn as |
|--------|----------|
| **Element event** (*Events* section of the element) | Bar from start to end; without an end, the bar runs to today (ongoing fact) |
| **Relationship with a period** (start, optional end) | Bar; without an end, up to today |
| **Relationship with a single date** | Point |
| **Date property** of an element | Point, or a bar if two properties form a period |

An entered end covers its whole precision: an end of "2021" lasts until 31 December 2021.

For date properties, the **Filters** panel → **Date properties** lets you untick those that should not count (a date of birth, for instance) and declare two properties as a **period** ("Start of facts → End of facts"): the element then shows as a bar from one to the other. See [Filters and views]({{< relref "filters-views" >}}).

### Labels and tooltips

Each row has a thumbnail (shape, colour and initial of the element) and a label. A relationship reads `Source → label → Target`, an event `Element: event`. When a bar is too short, the thumbnail and label are drawn right after it.

On hover, a tooltip gives the dates and the properties of the event. A time entered in another time zone is followed by the original time: `02:12 (03:12 Beirut)`. See [Dates and time zones]({{< relref "dates-timezones" >}}).

A vertical line marks today. A badge on a row counts its unresolved comments; the speech-bubble button in the toolbar hides or shows these badges.

### GPS positions

Location fixes from a device (an imported track) are events like any other, often by the thousand. When the dossier has some, the **Positions** button appears: turn it off to take them off the timeline while keeping them on the map.

### Added

The **Added** button swaps the chronology of the facts for that of the dossier: each element and link sits at the date it was added. Handy to replay the order in which the investigation was built. Causality is not offered in this mode.

---

## Scatter mode

The default mode: one row per dated item, in time order.

| Control | Effect |
|---------|--------|
| **Old ↑ / Recent ↑** | Oldest at the top, or most recent |
| **Causality** | Connects events of linked elements that are close in time (see below) |

### Causality

The **Causality** button looks, for each event, for the nearest earlier event of each linked element. The presets **30j**, **90j**, **1an** (default) and **5ans** (30 days, 90 days, 1 year, 5 years) set the largest gap between the two.

- A badge on the event counts its potential causes and consequences.
- Clicking the event draws the arrows and dims the rest. **Esc** returns to the full view.
- The arrow colour gives the gap: green up to 30 days, orange up to 180 days, red beyond.
- It is only computed when 500 rows or fewer are visible: zoom in or filter a large timeline.

{{< hint warning >}}
A *potential* causality is only closeness in time between two linked elements. It is a lead to check, not a conclusion.
{{< /hint >}}

---

## Swimlanes mode

Rows are grouped into **horizontal bands**, one per value of the criterion chosen in **Group by**. It reads as "who did what, when".

| Criterion | One lane per… |
|-----------|---------------|
| **Tag** | tag; an element with several tags shows in each. Untagged elements go to "No tag" |
| **Source** | source; the others go to "No source" |
| **Property** | value of a property; the others go to "Not set" |
| **Element** | element (see below) |

A criterion is offered only if it gives at least two lanes; **Element** always is.

In swimlanes, relationships are hidden by default. The **Links** button ("Show link durations") adds them.

### Lanes per element

Every dated element, or element at the end of a dated relationship, gets a lane. The **Lanes** selector ("N/M tags") restricts lanes to elements with some tags:

{{< screenshot "timeline-lane-tags.webp" "Lanes kept for accounts and companies" 760 >}}

- An element's own dates stay in its lane.
- A dated element linked to one of them shows in its lane: a meeting linked to three people appears in all three lanes, at the same instant.
- A dated relationship shows in the lane of each of its ends that has one.
- Everything else goes to a last **Other** lane.
- With no tag ticked, every element has its own lane.

{{< screenshot "timeline-element-lanes.webp" "Lanes per element, links shown: each dated transfer between two accounts appears in both accounts' lanes, the meeting with Horizon Holding" >}}

Lanes sharing rows are placed side by side, so that one fact forms a continuous column.

### Filtering tags

When grouping by tag, the "N/M tags" selector picks the lanes shown; **All tags** brings them all back.

### Reordering and collapsing

- Each lane has a handle (⠿) left of its name, visible on hover: drag and drop to reorder. The order is saved per dossier and per criterion, in this browser. The **Reset order** button (⇅) appears once a lane has been moved.
- The chevron (▶/▼) collapses a lane into a thin bar with its name and row count. Collapsed lanes are not remembered.

---

## Navigation

| Action | Effect |
|--------|--------|
| **Wheel** | Vertical scrolling |
| **Ctrl+wheel** (or Cmd) | Zoom around the pointer |
| **Drag** the background | Move through time |
| **Zoom in / Zoom out** (magnifiers) | Step zoom |
| **Presets** | Century, 10 years, 1 year, 6 months, 1 month, 1 week, 6h, 1h, 15 min, 1 min |
| **Today** | Centres on today |
| **All** | Fits the zoom to show every row |

The axis adapts its ticks to the zoom, from centuries down to minutes.

### Selection

Clicking a row selects the element or relationship and opens it in the side panel. The selection is shared with the other views.

When you come back to the timeline after changing the selection elsewhere (canvas, map, **Ctrl+K** search), it scrolls to the date and row of the selected element. An unchanged selection keeps your position.

---

## Density bar

Below the axis, a coloured band shows where events cluster: the darker the cell, the busier the period. It is shown by default; the **Density** button hides it.

The cell size follows the zoom: 7 days, 14 days, 1 month, 3 months, 1 year, 10 years or a century. **Clicking** a cell turns on the time filter for that period.

---

## Activity histogram

{{< screenshot "timeline-activity.webp" "Histogram by hour; three dates without a time are not counted" >}}

The **Activity** button shows above the timeline how events spread by **Hour** of the day, **Day** of the week or **Month** of the year: call hours, login days, seasonality.

- The count covers the rows shown (time filter included), in local time.
- A date too vague for the split is not counted: a date without a time in Hour mode, a date known to the month in Day mode. Their number shows under the selector ("No time: 3").
- Clicking a bar highlights the matching events and dims the others; a second click cancels.

---

## Time filter

{{< screenshot "timeline-filter.webp" "Period narrowed to 1 March – 15 April 2024" >}}

The **Filter** button shows the **Period** bar: only rows that **start** within the period stay visible.

| Control | Effect |
|---------|--------|
| **Handles** | Start and end of the period |
| **Area between the handles** | Drag to move the whole period |
| **Date fields** | Exact dates |
| **⏮ / ⏭** | Step back one month / Step forward one month |
| **▶** | Animate the period |
| **✕** | Clear the filter |

The animation keeps the length of the period and moves it forward one day every tenth of a second, up to the end of the timeline.

This filter applies to the timeline only. To play time on the canvas or the map, see [Temporal mode]({{< relref "temporal-mode" >}}).

---

## Export

The export icon in the toolbar offers three formats:

| Choice | Result |
|--------|--------|
| **Export to CSV** | One line per timeline item: `date_debut, date_fin, type, label, sublabel, couleur` |
| **SVG — visible range** | The timeline drawn as on screen, over the period shown |
| **SVG — whole period** | From the first to the last item, at least 1,600 px wide |

The time filter is respected: only visible rows are exported. The SVG keeps the displayed mode (scatter or swimlanes), the lane order and collapsed lanes, every row and every lane (not only those on screen). It is a vector drawing, sharp in print and editable in Inkscape or Illustrator. Thumbnails are drawn as shape and initial, without the images.

In anonymous mode, the SVG writes no label, initial or lane name, as on screen.

{{< hint warning >}}
The CSV export, however, writes labels in clear even in anonymous mode. Do not rely on anonymous mode for a CSV meant to be passed around.
{{< /hint >}}

---

## DataLake timeline

In DataLake mode (**DataLake** button in the tab bar), the Timeline view shows the chronology of the imported data: histograms of dated elements and links, then their list once the period is narrow enough. See [DataLake › Timeline]({{< relref "datalake#timeline" >}}).

---

## Use cases

| Scenario | How |
|----------|-----|
| **Dossier chronology** | Scatter, Old ↑ order |
| **Who was where, when** | Lanes per element, people's tags |
| **Relationship durations** | Swimlanes with **Links**, or scatter |
| **Habits** | Activity histogram by hour or day |
| **Chains of events** | Causality, 30j preset |
| **Source coverage** | Lanes per source |
| **Replaying the investigation** | **Added** |

---

**See also**: [Temporal mode]({{< relref "temporal-mode" >}}) | [Map view]({{< relref "map-view" >}}) | [Dates and time zones]({{< relref "dates-timezones" >}})

---
title: "Usage and views"
weight: 2
---

# Usage and views

Day to day in a dossier: create, organise, analyse, find your way.

---

## First steps

### I'm new, where do I start?

With the **guided tutorial**: button in the welcome banner, or the **graduation cap** icon. Bubbles show you where to click, and each step completes when you've actually done it. No "Next" button to hammer. It all happens in a practice dossier you can bin at the end, guilt-free.

### I have too many dossiers for cards

The two buttons right of the search switch from the grid to a dense list, one line per dossier, same **⋯** menu. Favourites (the star) stay grouped at the top. The choice is kept on this device.

### Create, connect, delete?

- **Create**: double-click on the canvas. Boom, an element. Or **E**, for the mouse-averse.
- **Connect**: drag from one element to another. The link creates itself.
- **Delete**: select, then **Delete** or **Backspace**. Classic.

### I made a mistake, can I undo?

**Ctrl+Z** undoes. **Ctrl+Shift+Z** redoes. It covers everything: creations, deletions, property changes, groups, filters, report sections.

### How do I group elements?

1. Select several (Ctrl+click or draw a rectangle)
2. Right-click → **Group**

They move together now. Beautiful.

### Can I merge two elements?

Yes. Select 2 elements → right-click → **Merge**. Choose which label to keep, the rest (properties, tags, files, links) is merged intelligently. Duplicate links are combined, self-links removed.

---

## Organise and analyse

### Where are the entity types? Person, company, phone...

There aren't any. On purpose. ZeroNeurone imposes no ontology: an element is whatever you say it is. A **person** is an element tagged `person`. A **place**, same thing. A concept nobody has invented yet? Same again.

**Tags** do all the work: they filter, colour, feed queries. And so you don't retype everything each time, **tag sets** attach a colour, a shape, an icon and suggested properties (date of birth, company number, IBAN...) to a tag. A few sets ship by default, everything is editable, nothing is sacred. Details in [Tags and properties]({{< relref "/features/tags-properties" >}}).

### Can I grade my information the Europol way?

Yes. Dossier panel → **Information evaluation** → pick **Europol (4x4)** or **Admiralty / NATO (6x6)**. Each element and link is then graded with two codes (e.g. **B2**: source mostly reliable, information known to the source). The choice applies to the whole dossier, collaborators included. Switching back to the ZeroNeurone model loses nothing: nothing is converted, everything is kept. Details in [Information evaluation]({{< relref "/features/evaluation" >}}).

### What are canvas tabs?

**Thematic workspaces** within a single dossier. One tab per hypothesis, per actor type, per time period... Elements from other tabs connected to yours appear semi-transparent. Handy for keeping things organized.

### How do I add GPS coordinates?

1. Select the element
2. Detail panel → **Location**
3. Type the coordinates, paste a `latitude, longitude` pair copied elsewhere, or **Pick on map**

More direct: in map view, right-click the spot → **New element**. It is born located.

### My map is completely flat, where is the 3D?

Off by default. **Views** panel → **Relief**: the globe for terrain and tilt, the building for buildings in volume (from zoom 14). Right-click + drag to tilt the map.

### What is this "+2" under my marker?

Two elements linked to this one that have no location: an account, a document, a handle... Click the badge and they unfold around it in dotted lines. Click again and they fold back.

### I want a 5 km perimeter around a place

**Zone** → **Circle** in the map toolbar, one click at the centre, move the mouse until "r = 5 km", a second click. The zone becomes an element like any other, with its area and radius as properties. See [Geographic zones]({{< relref "/features/map-view#geographic-zones" >}}).

### Can I write my report in it?

Yes. **Report** tab in the side panel: Markdown sections, and `[[` to cite an element. The reference becomes a clickable link to the graph — no more "see appendix 3, page 12". Starting from a blank page? **Synthesis** (toolbar) generates a structured first draft, for the whole dossier, one tab or your selection, in HTML, DOCX, Markdown or JSON+, or straight to print (PDF). Details in [Synthesis]({{< relref "/features/synthesis" >}}).

### Filters aren't enough anymore, now what?

**ZNQuery**, the home-grown query language. **Query** tab in the side panel, or `?` in search (Ctrl+K). Clicks for the shy, text for everyone else:

```
tag = "person" AND confidence > 70
WITHIN 2 HOPS OF tag = "suspect"
```

The second one brings back everything within two links of a suspect. Queries can be saved. The manual is in [Advanced queries]({{< relref "/features/queries" >}}).

### What about my photos' EXIF? File metadata?

ZeroNeurone reads it for you. Attach a photo, a PDF, an Office document or an email: it digs in and shows you what it found. Camera, capture date, author, modification dates, sender, an email's originating IP, tracking pixels... Tick what you care about, it becomes properties of the element.

A photo with **GPS coordinates**? The element lands straight on the map. Clicked "Ignore" a bit fast? The **information** icon on the file row runs the analysis again. And it all happens in your browser: your files don't go anywhere to be analysed. Details in [Attached files]({{< relref "/features/attachments" >}}).

### Can I attach a file to a link?

Yes. Select the link: its detail panel has a **Files** section, just like an element. Ideal for the document that proves the relationship itself: the sale deed, the transfer order, the call log. A paperclip and the file count appear under the link's label, and search finds the link through the file's text. Details in [Attached files]({{< relref "/features/attachments#files-on-a-link" >}}).

### Can I search inside an attached PDF?

Yes. Preview (eye icon) → **Ctrl+F**. It highlights, ignores accents, **Enter** for the next one. A scanned PDF with no text, however, has nothing to say to you.

### Can I move the side panel?

Yes. Position button in the panel header — menu with right, bottom, left or detached window. The choice is remembered (except detached mode). Its tabs can be reordered too: drag an icon onto another.

---

## Views and large graphs

### What's the Matrix view?

A **spreadsheet** of your elements, or of your links. Key **4**. Sorting, per-column filters, double-click editing, copying, CSV, XLSX or ODS export. Like Excel, but wired to the dossier: what you fix in a cell is fixed everywhere. Details in [Matrix view]({{< relref "/features/matrix-view" >}}).

### I filtered the matrix, but the map still shows everything

As expected: column filters stay in the matrix. Click **All views**: they become a query, and the canvas, map and timeline follow.

### I typed a date in the matrix and nothing changed

The cell did not understand it. Dates are written `2024-03-15`, or `2024-03-15 14:30` with a time. Anything that does not read as a date is ignored, rather than turning your date into text.

### And the Timeline?

Key **3**. Everything dated, laid out in time: events, relationships, date properties. The **density bar** shows the busy periods (a click filters on them), **swimlanes** answer "who did what, when", and the **activity histogram** gives habits away: morning calls, Sunday logins. Details in [Timeline]({{< relref "/features/timeline" >}}).

### My event stretches all the way to today, is that normal?

Yes: no end date, so an ongoing fact. A lease with no end, an account never closed... Give it an end in its element and the bar stops. For a one-off fact, use the same date as start and end.

### I can't see my relationships in the swimlanes

Hidden by default in swimlanes mode, so as not to drown everything. **Links** button in the timeline toolbar.

### Does it find things on its own?

Only when you ask.

- The **Insights** panel puts the graph through the wringer: **clusters** (who hangs out with whom), **centrality** (who's in the middle of everything), **bridges** (those linking two worlds), isolated elements, cycles. Select two elements and it finds the **shortest path** between them. Details in [Graph analysis]({{< relref "/features/graph-analysis" >}}).
- The **Suggestions** tab (light bulb icon) → **Analyze dossier** spots the links your data hints at: two people with the same phone number, two suspects in the same place at the same time... Nothing is created without your approval. The analysis never runs in the background, and only covers displayed elements (filters and tab included). Details in [Link suggestions]({{< relref "/features/link-suggestions" >}}).

It shows, you conclude.

### My graph looks like a plate of spaghetti

A classic past 200 elements. Three remedies:

- **filters**, to show only what matters (tags, confidence, properties...);
- **Focus** mode (**F** key), to isolate an element and its neighbourhood;
- **views**, to save a setup and come back to it in one click.

Details in [Filters and views]({{< relref "/features/filters-views" >}}).

### I can't find an element anymore

**Ctrl+K**. Search digs through labels, notes, tags, properties... and even the text of attached PDFs and documents. It forgives typos: "dupond" finds "Dupont".

### What about large dossiers?

ZeroNeurone is measured and tested, collaboration included, on dossiers of **10,000 elements and 15,000 links**. Creating, deleting, undoing and switching tabs stay fast. Zoomed out over more than 1,500 elements on screen, the whole graph (elements and links) is drawn in one pass: panning and zooming stay smooth, and every link is visible. You can select (click, Shift+box), open the context menu, and move an element or the selection by grabbing it exactly (next to it, dragging pans the view). A link is selected with a click, except where several lines cross: the click then clears the selection, zoom in to aim. To link elements, zoom in. Zoomed in, beyond 500 elements, links are hidden during pan/zoom.

**Operational limit: about 12,000 elements on a single tab.** Beyond that, the dossier opens and displays, but navigation becomes less smooth.

For a larger dossier, **split it into tabs** (by theme, source or period): a tab only draws its elements and their direct neighbours, so navigation stays fast whatever the total size of the dossier. See [Canvas tabs]({{< relref "/features/canvas-tabs" >}}).

**Properties** weigh too: an open dossier's graph is loaded whole in memory. Bulk data (hundreds of thousands of rows and more) goes into the dossier's DataLake, read through queries and never loaded whole. Measurements (import, opening, search, matrix) by number of elements and properties are in [Limits and performance]({{< relref "/reference/performance" >}}).

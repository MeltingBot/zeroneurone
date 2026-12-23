---
title: "DataLake"
weight: 3
---

# DataLake

Large volumes: a dossier's DataLake and the DataLakes shared between dossiers.

---

## A dossier's DataLake

### What's the DataLake?

Your dossier's bulk storage. Records of 30,000 calls, a directory of 200,000 subscribers: that doesn't go into the graph, it goes into the DataLake. The rows stay on disk, you search them, and you copy into the graph only what matters. Details in [DataLake]({{< relref "/features/datalake" >}}).

### When do I use it?

As soon as the file is big. Past 20,000 rows, the import offers **Destination**: *Canvas* or *DataLake*. The DataLake is advised from there, and required past 100,000.

### The import doesn't offer the DataLake

Three suspects:

- fewer than 20,000 rows: the file simply goes into the graph;
- the dossier is still in the old storage (an icon flags it on its card): accept the migration to NeuroneDB the import offers;
- private browsing: Safari and Firefox refuse file storage there, so no DataLake.

### I imported the directory, then the calls, and the numbers are duplicated

The calls import finds the directory's numbers only if the directory declared them as **Identifier**. When importing the directory, set the number column to *Identifier*, then import the calls: each call connects to its subscriber.

### Wrong import, Ctrl+Z?

No: an import into the DataLake cannot be undone. **Empty the DataLake** (the bin at the top of the DataLake panel) starts over, then import again. Your graph doesn't move.

### Ctrl+K doesn't find my rows

Normal: **Ctrl+K** searches the graph. For the DataLake, use the **Search** field of the DataLake panel, the matrix, or a query aimed at the **DataLake**.

### I see blobs of colour instead of points

That's density: past 4,000 points on screen, the canvas counts instead of drawing. Zoom in, the points come back.

### How do I get a number out of the DataLake?

Open its record (search, click on a point, matrix, timeline...), check the correspondents you care about, **Add to graph**. Their links follow. One **Ctrl+Z** undoes the whole addition. 500 elements at most at once: the graph stays an analysis graph.

### Do my colleagues see my DataLake?

No. It stays in your browser, even in a shared session. What you add to the graph, though, goes into the collaboration like everything else. To hand them the DataLake: the dossier's ZIP export, it's inside.

### I typed my query on the DataLake and nothing happens

On the DataLake, a query waits to be run: **Execute** (the triangle at the top of the panel) or **Ctrl+Enter**. On the graph it applies as soon as it is valid; over hundreds of thousands of rows, nobody wants a full read at every keystroke.

### I just want a number's calls in March, without learning the syntax

**Guided** mode of the **Query** panel: **What** = Links, **Who** = the number, **When** = 1 to 31 March, then **Execute**. The query is written underneath; copy it if you want to touch it up in Text mode. See [Guided mode]({{< relref "/features/queries#guided-mode" >}}).

### How many subscribers per operator?

A query on the subscribers, then **Group by…** (the bar chart above the results) and the `operateur` field: one row per value, with its count. A click on a row narrows the query to that value. For sums or averages, take the DataLake out as Parquet.

### The first query is slow?

The first one on a field, yes: ZeroNeurone builds its index ("Indexing" is shown). The next ones benefit from it. Orders of magnitude in [Limits and performance]({{< relref "/reference/performance" >}}).

---

## Shared DataLakes

### Dossier's DataLake or shared DataLake?

The dossier's DataLake is the call records of *this* case. The shared DataLake is the directory, the company register, the antenna list: what will come in handy in the next one. You import it once from the home page's **DataLakes** tab, then each dossier opens it with its **DataLake** button. Details in [Shared DataLakes]({{< relref "/features/referentials" >}}).

### I re-import the updated directory, do I lose my corrections?

No, they stay. By default, a row already there (same id) is left alone and the new ones are added. Check **Replace the elements already present (same id)** to rewrite the rows from the file. The checkbox only appears when a column is set to **Identifier**: one more reason to do it at creation.

### I corrected a row of a shared DataLake: do the other dossiers follow?

The row, yes: it is corrected for everyone. The copies in the other dossiers' graphs, no: nobody touches your graph behind your back. When those dossiers open, a notice flags the copies that differ; **View**, check what you want to follow, **Realign**. Or **Ignore**.

### My dossier says a copy differs, but I'm the one who corrected it

The **Also in the graph** checkbox was unchecked: you corrected the shared DataLake, not the copy in your graph. **View**, check, **Realign**, done.

### I have two directories that overlap

**⋯** menu of one → **Merge into another shared DataLake**, matching by **Id** (or by the number's property). Common rows complete each other, the others are added. The source can only be deleted on the way if no dossier uses it.

### How do I hand a shared DataLake to a colleague?

**⋯** menu of its card → **Export**, as `.znzip` if it travels. Your colleague clicks **Import** in their **DataLakes** tab. The shared DataLake keeps its identifier: if you hand over your dossiers too, their copies find it.

### I import a dossier and it says a shared DataLake is missing

A dossier's archive carries its copies, not the shared DataLakes they come from. Nothing is lost: import the shared DataLake's archive (**DataLakes** tab → **Import**) and the copies plug back in.

---
title: "Shared DataLakes"
weight: 16
---

# Shared DataLakes

A **shared DataLake** is a DataLake common to every dossier in this browser: a list of companies, addresses or subscribers, imported once and consulted from each investigation. A dossier's DataLake stays with that dossier; a shared DataLake belongs to none.

A dossier does not contain the rows of the shared DataLake. It keeps **copies** of them: the rows added to its graph.

---

## Creating a shared DataLake

1. On the home page, open the **DataLakes** tab.
2. Click **New DataLake**, type the name, then click **File…**.
3. Choose the file (CSV, TSV, JSON, XLSX, ODS, Parquet) and set the mapping as for an import into the DataLake.

The **DataLakes** tab shows one card per shared DataLake, with its number of elements and links, and the number of dossiers holding copies of it. It can be searched by name and sorted by name or creation date. The tab address (`?tab=datalakes`) can be bookmarked.

The **DataLake actions** menu of each card gives Rename, Re-import, Export, Merge and Delete.

**Re-import** adds a file to an existing shared DataLake. Corrections already made to its rows are kept.

---

## Shared DataLake page

A click on a card opens the shared DataLake's page. It holds:

- the title, edited in place (**Enter** or leaving the field confirms, **Esc** cancels);
- the Re-import, Export, Merge and Delete actions, as icons;
- the table of its rows, over the full width: label, tag, then every property (long values are cut, the full text shows on hover). It is read a hundred rows at a time, with the previous and next arrows; a large shared DataLake is never loaded whole;
- a search box above the table: it reads the same fields as the search of the dossiers, most relevant rows first;
- on the right, a narrow column: the counts, the facts of the database, the tags, the properties, and the dossiers holding copies of it (with the number of copies; a click opens the dossier).

**Tags.** One bar per tag, sized by its number of elements (the largest thirty are listed). A click on a bar limits the table to that tag; a click on the bar again, or on the cross of the tag shown above the table, lifts the filter. It combines with the search.

**Properties.** For each property, the share of rows where it is filled and the number of distinct values. A property holding a list counts its row once; a number and its text (30007, "30007") are one value. Beyond 10,000 distinct values the number is preceded by "≥". A magnifier marks the properties the search reads.

**Statistics.** Tags and properties are counted over the whole shared DataLake while it is imported, then kept in its database (encrypted with it): the page shows them at once, even for hundreds of thousands of rows. Their date is in the info. Any change to the rows (a correction, a deletion, a write by a plugin) marks them out of date: they stay shown with a warning triangle until the **Recompute** button counts them again (one pass over the whole DataLake). A DataLake created before this version computes them once, when its page is first opened.

**Info.** Creation date, date of the last import or merge (blank for a shared DataLake created before it was kept), size on disk when the browser can tell, the date of the statistics (with the recompute button), and whether the database is encrypted.

**Back to DataLakes** returns to the tab. After a deletion, or a merge that deletes the source, the page closes onto the list or onto the target DataLake.

When the shared DataLake's database is unreadable, the page offers its recovery in place of the table.

---

## Viewing a shared DataLake from a dossier

As soon as a shared DataLake exists, the **DataLake** button of the tab bar opens a menu: **Dossier's DataLake** (when the dossier has one), then the shared DataLakes by name. The button shows the name of the open shared DataLake.

A shared DataLake is used like the dossier's DataLake: DataLake panel, canvas, map, timeline, matrix and ZNQuery queries.

- **Add to graph** copies the chosen rows into the dossier's graph. A copy carries the `DataLakeRef` property, which names its shared DataLake.
- **Correcting** a row (record, bulk correction from a query) changes the shared DataLake for every dossier. The correction is carried over to the copies of the open dossier.
- Deleting rows or emptying the shared DataLake is not possible from a dossier: other dossiers may hold copies.

---

## Copies to realign

When a dossier opens, ZeroNeurone compares its copies with their shared DataLake's rows. When rows have changed since (correction made from another dossier, re-import, imported archive), a notice says so: "N copies differ from their shared DataLake". **View** opens the **Copies to realign** window.

- For each copy, the fields that differ: the **Copy** value, the **Shared DataLake** value, and the dossier the correction came from.
- Nothing is ticked at first: a copy changed by hand in the graph is listed too, and realigning it would overwrite that change.
- **Realign** replaces the fields of the ticked copies with the shared DataLake's. **Ctrl+Z** undoes it.
- **Ignore** keeps the ticked copies as they are. They are no longer flagged until their row changes.
- Copies whose row is no longer in the shared DataLake are counted apart.

---

## Export, import, delete

From a card, or from the shared DataLake's page:

- **Export** produces an archive of the shared DataLake (its rows and their links), plain (`.zip`) or encrypted with a password (`.znzip`).
- **Import an archive…** (button of the **DataLakes** tab) recreates the shared DataLake in another browser, with the same identifier: the dossiers' copies find it again. When the shared DataLake is already there, ZeroNeurone offers to **Replace** its rows; the copies are then checked at each dossier's next opening.
- **Merge** takes the rows of one shared DataLake into another, and can delete the source afterwards.
- **Delete** lists the dossiers holding copies and offers to export it first. The copies stay in the graphs, without their shared DataLake.

A shared DataLake's archive is not imported as a dossier or as a dossier's DataLake: ZeroNeurone refuses it and points to the **DataLakes** tab of the home page.

### Dossier exported with copies

A dossier's ZIP export contains its copies and the names of the shared DataLakes they come from, not the shared DataLakes themselves. On import in another browser, a warning names the missing shared DataLakes. The copies are kept; import the shared DataLake's archive to link them again.

---

## Several tabs

A shared DataLake can be open from several tabs at once. A tab releases it 5 seconds after its last read, or as soon as it goes to the background, and reopens it by itself on the next read. Deleting it, replacing its rows and changing the encryption require that no other ZeroNeurone tab uses it: if ZeroNeurone refuses an action for that reason, retry once the other tab has released it, or close it.

When at-rest encryption is on, shared DataLakes are encrypted like dossiers.

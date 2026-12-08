---
title: "Shared DataLakes"
weight: 16
---

# Shared DataLakes

A **shared DataLake** is a DataLake common to every dossier in this browser: a list of companies, addresses or subscribers, imported once and consulted from each investigation. A dossier's DataLake stays with that dossier; a shared DataLake belongs to none.

A dossier does not contain the rows of the shared DataLake. It keeps **copies** of them: the rows added to its graph.

---

## Creating a shared DataLake

1. On the home page, click **Shared DataLakes**.
2. Type the **Name of the new shared DataLake**, then click **File…**.
3. Choose the file (CSV, TSV, JSON, XLSX, ODS, Parquet) and set the mapping as for an import into the DataLake.

The **Shared DataLakes** window lists each shared DataLake with its number of elements and links, and the number of dossiers holding copies of it.

**Re-import** adds a file to an existing shared DataLake. Corrections already made to its rows are kept.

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

From the **Shared DataLakes** window:

- **Export** produces an archive of the shared DataLake (its rows and their links), plain (`.zip`) or encrypted with a password (`.znzip`).
- **Import an archive…** recreates the shared DataLake in another browser, with the same identifier: the dossiers' copies find it again. When the shared DataLake is already there, ZeroNeurone offers to **Replace** its rows; the copies are then checked at each dossier's next opening.
- **Delete** lists the dossiers holding copies and offers to export it first. The copies stay in the graphs, without their shared DataLake.

A shared DataLake's archive is not imported as a dossier or as a dossier's DataLake: ZeroNeurone refuses it and points to the **Shared DataLakes** window.

### Dossier exported with copies

A dossier's ZIP export contains its copies and the names of the shared DataLakes they come from, not the shared DataLakes themselves. On import in another browser, a warning names the missing shared DataLakes. The copies are kept; import the shared DataLake's archive to link them again.

---

## Several tabs

A shared DataLake can be open from several tabs at once. Deleting it and replacing its rows require that no other ZeroNeurone tab uses it: close the other tabs when ZeroNeurone says so.

When at-rest encryption is on, shared DataLakes are encrypted like dossiers.

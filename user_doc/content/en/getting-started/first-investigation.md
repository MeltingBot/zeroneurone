---
title: "First Dossier"
weight: 1
---

# Create Your First Dossier

A **dossier** in ZeroNeurone is a complete workspace containing your elements, links, views, and attached files.

{{< screenshot "dossier-list.webp" "Investigation list" >}}

## Create a Dossier

1. From the home page, click **New Dossier**
2. Give your dossier a name
3. (Optional) Add a description


## Open an Existing Dossier

Click on a dossier card in the list to open it. On the presentation page, **Resume** lists the three dossiers modified last (archived ones and those hidden in discreet mode are left out): one click opens one.

A dossier opens in only one browser tab at a time. Opened in a second tab, it is refused there; **Open here** takes it over, and the tab that held it goes back to the home page. See [One dossier, one tab]({{< relref "../reference/data-storage#one-dossier-one-tab" >}}).


## Organize Your Dossiers

### Search and Filters

The search bar lets you filter dossiers by name or description. Combine with tag filters to quickly find your dossiers. Press `/` anywhere on the list to put the cursor in the search. The tabs show the number of dossiers and of DataLakes.

### Grid or List

{{< screenshot "dossier-list-view.webp" "List view: favourites first, two dossiers hidden in discreet mode (crossed eye; French interface)" >}}

Two buttons next to the search switch between the grid of cards and a dense list, one line per dossier with the same menu. The choice is kept on this device. Favorites are grouped in both views.

### Dossier Tags

Associate tags with your dossiers to organize them by theme, client, status, etc.

1. Click the **⋯** menu on a card
2. Select **Manage tags**
3. Add existing tags or create new ones
4. Added tags serve as filters on the home page

Useful tag examples:
- By status: `In Progress`, `Archived`, `Urgent`
- By theme: `Cyber`, `Fraud`, `HR`
- By client: `Client-A`, `Project-X`

### Favorites

Click the star on a card to mark a dossier as favorite. Favorites appear first in the list. They are grouped under **Favorites**, the other dossiers under **Others**. A small two-person icon marks a dossier shared in collaboration.

### Sorting

Use the sort selector to order your dossiers:
- **Recent** — By modification date (default)
- **Created** — By creation date
- **Name** — Alphabetical

### Archiving

Archive completed or inactive dossiers to declutter the home page without deleting them.

1. Click the **⋯** menu on a card
2. Select **Archive**
3. The dossier disappears from the list by default

To show archived dossiers, click the **Archived (N)** button in the toolbar. Archived dossiers appear with reduced opacity and an "Archived" badge.

To unarchive a dossier, open the **⋯** menu and select **Unarchive**.

### Discreet mode

{{< screenshot "dossier-discreet.webp" "Discreet mode on: hidden dossiers become grey bars (French interface)" >}}

To show ZeroNeurone (a demo, a shared screen) without showing some dossiers: **⋯** menu of a card, **Hide in discreet mode** (a small crossed eye marks the card). The **Discreet mode** button in the header (eye) turns the masking on: hidden dossiers keep their place, their name, tags, counts and dates replaced by grey bars; clicking the card still opens the dossier.

In discreet mode, search and tag filter do not find hidden dossiers, the filter does not list their tags, and the list of dossiers using a DataLake masks them too. Sorted by name, hidden dossiers come after the others. The **⋯** menu of a masked card only offers **Show in discreet mode** and archiving. Inside an open dossier nothing changes.

A DataLake hides the same way: **⋯** menu of its card, **Hide in discreet mode**. In discreet mode its card turns into grey bars, the search does not find it, and the merge target choice names it "Hidden DataLake". Its page still opens from the card.

The mark and the mode are preferences of this device: they are not part of an export, a backup or a shared session.


## Dossier Actions

Click the **⋯** menu on a card to:

- **Rename** — Edit the name and description
- **Manage tags** — Add or remove tags
- **Export ZIP** — Save as ZIP archive
- **Archive / Unarchive** — Hide or restore a dossier
- **Delete** — Permanently delete (with confirmation)

{{< hint warning >}}
**Warning**: Deletion is irreversible. Consider exporting your data first.
{{< /hint >}}

## Dossier Structure

A dossier contains:

| Component | Description |
|-----------|-------------|
| **Elements** | The nodes of your graph (people, places, objects...) |
| **Links** | The relationships between elements |
| **Views** | Saved filter and display configurations |
| **Files** | Documents, images, PDFs attached to elements |

---

**Next step**: [Understand the interface]({{< relref "interface" >}})

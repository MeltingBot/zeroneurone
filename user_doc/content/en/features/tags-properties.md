---
title: "Tags and Properties"
weight: 2
---

# Tags and Properties

Enrich your elements and links with **tags** for categorization and **properties** for structured data.

{{< screenshot "tags-manager.webp" "Tag manager" >}}

{{< screenshot "properties-section.webp" "Element Properties section" >}}

## Tags

Tags are free-form labels to categorize your elements and links.

### Add Tags

1. Select an element or link
2. In the detail panel, **Tags** section
3. Type a new tag or select an existing one


### Suggested Tags

ZeroNeurone suggests tags already used in the dossier to maintain consistency.

### Rename a Tag

Rename a tag everywhere in the current dossier:

1. In the detail panel, hover over the tag and click the **pencil** icon (or double-click the name)
2. Type the new name, confirm with **Enter** (Escape to cancel)

The rename applies to **every element and link of the current dossier** carrying that tag, as well as the suggestion list. If the tag matches a tag set, its appearance (icon, color, shape) is carried over under the new name. Other dossiers are not affected.

### Tag Order and Main Tag

Tag order matters: the **first tag** is the main tag. It is the one shown by the **First** canvas display option, and the one some exports use.

When an element or link carries several tags, the main tag is outlined. To change the order, drag a tag onto another one in the detail panel: it takes its place.

### Filter by Tags

Use the **Filters** panel to display only elements with certain tags.


### Tag Sets

Tag sets are predefined templates that associate each tag with a default appearance and suggested properties.

**Access the manager**: **Tags** icon (Manage tags) in the home page header or in the top bar of an open dossier

Each tag set defines:

| Attribute | Description |
|-----------|-------------|
| **Name** | Unique tag name |
| **Description** | Concept description |
| **Color** | Default color applied to the element: a palette color, or any shade with the **+** box |
| **Shape** | Default shape (circle, square, diamond, rectangle, hexagon) |
| **Icon** | Associated icon |
| **Icon colour** | Colour of the icon when the element is shown as its icon; **Automatic**: dark or light after the element's colour |
| **Suggested properties** | List of pre-typed properties offered when the tag is applied |

When you apply a tag from a set to an element, its appearance (color, shape, icon and icon colour) is automatically defined and the suggested properties are offered. Suggested properties are also offered when the tag is added to a link or to the dossier itself (**Detail** tab, with nothing selected).

**Apply to existing elements**: editing a tag set does not change the elements already carrying it. With a dossier open, the editor offers **Apply to the open dossier**, with two boxes and the number of elements concerned:

- **Appearance**: the set's color, shape, icon and icon colour, for the elements whose main (first) tag it is. Only the settings the set defines are applied.
- **Missing properties**: adds, empty, the suggested properties missing from the elements with the tag; values already filled in stay.

A single **Ctrl+Z** undoes it.

**Import/Export**: Tag sets can be exported and imported in JSON or CSV format for sharing between dossiers. Referenced custom icons are embedded in the JSON. Tag sets used in a dossier are also included in the dossier export (ZIP/JSON) and recreated on import when they do not already exist.

### Custom Icons (SVG)

In addition to the built-in icons (Lucide), you can import your own SVG icons — for instance service logos (GitHub, Discord…) downloaded from [Simple Icons](https://simpleicons.org):

1. Open the icon picker (tag set, or a tag's icon in the detail panel)
2. In the **My icons** section, click the import button and choose an `.svg` file (64 KB max)
3. The icon is sanitized (scripts and external references stripped), converted to monochrome, and automatically follows the theme color

Imported icons are global (available in every dossier) and travel with dossier and tag set exports. To delete one, hover over it in the picker and click the trash icon.

> **Licensing**: ZeroNeurone does not bundle any brand logo. If you import a service's logo, its use is your responsibility (trademark law).

**Built-in sets**: ZeroNeurone provides default tag sets (Person, Company, Bank Account, Location…). They cannot be deleted but can be modified. The **Reset** button restores the default sets.

### Tag Display on Canvas

In the **Views** panel, configure tag display:

| Option | Description |
|--------|-------------|
| **None** | Tags hidden |
| **First** | Show only the first tag |
| **All** | Show all tags |

### Elements Shown as Their Icon

In the **Views** panel, the **Tag icons** option shows each element that has an icon as that icon, in place of its label or media. The element keeps its colour and shape, and its name goes under it. The map has the same option in its display settings.

{{< screenshot "canvas-tag-icons.webp" "Elements shown as their tag's icon, with the dossier legend" >}}

- The icon and its colour are those of the **main tag** (the first one), copied onto the element when the tag is added, like the colour and shape. They travel with the dossier and are shared in collaboration.
- An element without an icon of its own (tagged before its tag had one) shows the icon of its first tag that has one, and follows its changes. **Appearance** shows it.
- Changing a tag set's icon does not change the elements that already have their own: use **Apply to the open dossier**, or the element's **Appearance** section (also for a multiple selection), which lets you pick another icon, its colour, or remove it.
- An icon removed in **Appearance** stays removed: the element no longer takes its tag's.
- A **custom icon** shows only on the devices where it was imported. Elsewhere, the element is shown as usual.
- The option applies to this device. It is kept in the canvas PNG and SVG exports and in the map SVG export.

---

## Custom Properties

Properties allow you to add structured data to your elements and links.

### Property Types

| Type | Usage |
|------|-------|
| **Text** | Free string |
| **Number** | Numeric value |
| **Date** | Date with picker |
| **Boolean** | Yes/No |
| **URL** | Clickable link; several URLs possible, one per line: hovering a row, **+** adds one, **×** removes it |
| **Email** | Email address |
| **Phone** | Phone number |
| **Datetime** | Date and time with picker |
| **Choice** | Dropdown with predefined options |
| **Geo** | Geographic coordinates (point or polygon) |
| **Country** | Country selector (with flag) |
| **Link** | Reference to another element in the dossier |

### Add a Property

1. Select an element
2. **Properties** section in the detail panel
3. Click **+ Add property**
4. Choose the type and enter the value

### Save Properties to a Tag

To reuse an element's properties on other elements with the same tag, click **Save to tag** under its properties (shown when the element has at least one tag and one property).

1. Choose the tag: a tag missing from the tag sets is marked "new" and will be created
2. Tick the properties to save; those the tag already suggests are greyed out ("already in tag")
3. **Save**

Only each property's **name** and **type** are saved, never its value (for a choice list, the known choices are kept). The properties become suggested properties of the tag in the [tag sets](#tag-sets): they will be offered each time this tag is added.


### Predefined Properties

Create property templates to speed up data entry:

1. Menu **⋯** → **Settings** → **Properties**
2. Define your properties with name, type, and default values


### Display Properties on Canvas

1. **Views** panel → **Property display**
2. Check the properties to display as badges


### Extract a Property to Element

Turn a property into a standalone element on the canvas:

1. Hover over the property in the detail panel
2. Click the **↗** icon (Extract to element)
3. A new element is created with the property **value**, linked to the source element
4. The property **name** becomes the link label and a tag of the new element (`Email`: `Alice —Email→ alice@example.com`, tag `Email`)

A geo property gives the new element its position, a date property its date; it keeps the source of the original element. The property is removed from the source element. This operation is undoable with **Ctrl+Z**.

---

## Confidence and Source

### Confidence Level

Each element and link can have a confidence level (0-100%).


| Level | Suggested Meaning |
|-------|-------------------|
| 0-25% | Rumor, unverified |
| 25-50% | Single source, needs confirmation |
| 50-75% | Multiple sources |
| 75-100% | Verified, documented |

### Visual Indicator

Enable the confidence indicator in **Views** to see the level directly on the canvas (colored border).


### Source

Document the origin of each piece of information:

- Reference document
- Testimony
- Database
- Direct observation

---

## Dates and Periods

### Simple Date

For elements: a single date (point-in-time event).

### Period (links)

For links: start date and optional end date.


These dates are used by the **Timeline** for chronological visualization.

---

**See also**: [Filters and views]({{< relref "filters-views" >}})

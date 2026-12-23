---
title: "Map View"
weight: 5
---

# Map View

The map places the dossier's geolocated elements, their links and their zones on an OpenFreeMap, OpenStreetMap or satellite basemap, flat or in relief.

{{< screenshot "map-view.webp" "Map view: grouped elements, links and the Views panel settings" >}}

## Opening the map

| Method | Action |
|--------|--------|
| Key **2** | Switches to the map view |
| **Map** button | At the top, between Canvas and Timeline |

The toolbar counter gives the number of elements and links shown: "12 element(s) located (10 link(s))". With a filter or a query, it says how many are kept: "598 / 1034 element(s) located". A dossier without any position shows "No geolocated elements".

---

## Geolocating an element

### From the detail panel

1. Select an element
2. Open the **Location** section
3. Type the latitude and longitude, or click **Pick on map**: search for an address or click on the map to place the marker, then confirm
4. **Save** records the position

**View on map** switches to the map view and centres the element. **Clear** (tooltip "Remove location") removes the position.

A marker can also be moved directly on the map by dragging it. This is not possible for an element whose position is locked (right-click → **Organize** → **Lock position**), nor for a marker that comes from an event.

### Copying / pasting GPS coordinates

- **Copy**: the button next to "GPS Coordinates" copies `latitude, longitude` (6 decimals), ready to paste into Google Maps or another tool.
- **Paste**: paste a `latitude, longitude` pair into either field, both fill in. Comma, semicolon or space as separator, and cardinal points recognised (`48.8566 N, 2.3522 E`).

The same actions exist on the coordinates of each **event** of an element.

---

## Navigating and selecting

### Navigation

| Action | Result |
|--------|--------|
| **Drag** | Move the map |
| **Wheel** | Zoom |
| **Double-click** | Zoom in |
| **Right-click + drag** | Tilt and rotate |
| **Compass** (top right) | Puts north back up |

### Selection and menus

| Action | Result |
|--------|--------|
| **Click a marker** | Selects the element |
| **Shift+click / Ctrl+click** | Adds the element to the selection or removes it |
| **Click on empty map** | Clears the selection |
| **Right-click a marker** | Element menu: **Open details**, **Focus mode**, **Analyze**, **Organize**, **Hide**, **Show only**, **Select neighbors**, **Delete**; with two elements selected, **Connect** |
| **Right-click a link** | **Open details**, **Edit label**, **Reverse direction** (directed link), **Select both ends**, **Delete link** |
| **Right-click a zone** | The zone's menu (including **Edit shape**), with **New element** and **Zone** at that spot |
| **Right-click the map** | **New element** geolocated at that spot, or a **Zone** to draw (**Polygon**, **Circle**, **Square**); on the canvas, the new element takes the free spot closest to the centre |

{{< screenshot "map-context-menu.webp" "Right-click on the map: new element or zone at that spot" 540 >}}

When elements are selected, the toolbar shows **Selection** (frame the view on them) and a bin (**Delete selection**).

---

## Searching for a place

The **Search a place...** field of the toolbar centres the map on an address or a place:

1. Type a place name or an address
2. **Enter** or the magnifier
3. The map frames the result and marks it with a dot for 8 seconds

{{< hint warning >}}
The search goes through Nominatim (OpenStreetMap): **the text you type leaves your device**, as the field's tooltip says. Do not type a sensitive address from the case if that leak matters; type the coordinates in the **Location** section instead.
{{< /hint >}}

Results follow the interface language.

---

## Markers

Markers take on the appearance of the elements:

| Property | On the map |
|----------|------------|
| **Colour** | Marker colour |
| **Shape** | Circle, square, rectangle, diamond, hexagon, as on the canvas |
| **Image** | Thumbnail of the first attachment (blurred when media are hidden) |
| **Tag icon** | With the **Tag icons** setting, the icon in a larger shape, in place of the thumbnail |
| **Name** | Under the marker, cut at 12 characters; hidden in anonymous mode |
| **Selection** | Highlighted border |

### Grouping

Nearby markers group into a badge that gives their number. A click zooms in until they separate. When they sit at the same spot (a company and its manager at the same address), the click fans them out around the point.

### Elements without a location

A located element directly linked to elements without a location (no coordinates, no located event) carries a dashed `+N` badge under its name.

{{< screenshot "map-unlocated.webp" "+2 badge unfolded: an email and a statement linked to Marc Delmas, without a location" 450 >}}

- A click on the badge unfolds these elements around the marker, joined by dotted lines; a second click folds them back
- A click on an unfolded element opens its details
- Beyond 12, the last `+N` label selects all the others
- Hidden or filtered-out elements do not count; in temporal mode, only active links count

---

## Links

Links between located elements are drawn from one marker to the other:

- the link's colour and style (solid, dashed, dotted);
- an arrow for a directed link;
- the label in the middle, unless **Link labels** is off;
- a click selects the link, a right-click opens its menu.

---

## Geographic zones

A zone is an element whose position is an area: a surveillance perimeter, an area of interest, an operating sector.

### Creating a zone

The toolbar's **Zone** button draws the shape picked in the arrow next to it; right-clicking the map offers the same shapes.

| Shape | Drawing |
|-------|---------|
| **Polygon** | One click per vertex; double-click, or click the first point, to close |
| **Circle** | 1st click at the centre, the mouse sets the radius (shown live: "r = 17.19 km"), 2nd click to confirm |
| **Square** | 1st click at the centre, the mouse sets the size, 2nd click to confirm |

{{< screenshot "map-zone-draw.webp" "Drawing a circle: the radius shows while you draw" 400 >}}

**Escape** cancels the drawing in progress. The zone created is called "New zone", with the **Zone** tag and the properties **Surface** and, for a circle, **Rayon** (these two property names are the same in every language).

### Editing a zone

Double-click the zone, or choose **Edit shape** in its menu or in the **Location** section of its details (**Geometry** part; the map opens and frames the zone).

| Shape | Editing |
|-------|---------|
| **Polygon / Square** | Drag a vertex to move it; click a midpoint to add a vertex; right-click a vertex to remove it (3 vertices at least) |
| **Circle** | Four handles (N, E, S, W) set the radius |

{{< screenshot "map-zone-edit.webp" "Circle being edited: cardinal handles, and the Geometry part of the details" >}}

Click outside the zone to save, **Escape** to cancel. A zone that comes from an event cannot be edited on the map: use the event editor.

### Moving a zone

Drag the zone's central marker: the shape follows, unchanged.

### Coordinates as text and relief

- The `<>` icon next to **Edit shape** (**Edit as GeoJSON**) shows the zone's vertices as text, as a list of `[longitude, latitude]` pairs (3 at least), editable.
- On an **event**, the **GeoJSON** button accepts a `Polygon` pasted from an external tool (QGIS, geojson.io…), alone or inside a `Feature` or a `FeatureCollection`.
- The **3D** button next to the altitude (**3D Extrusion**) raises the zone as a volume, at a height taken from its **Altitude**.

---

## Density

The **Density instead of markers** button (flame, **Density** group of the **Views** panel) replaces markers and groups with a heat map: it shows where elements concentrate. Links stay as thin lines, without labels or arrows. The counter becomes "13 density point(s)".

{{< screenshot "map-density.webp" "Density: the dossier's concentrations, with the legend and the Intensity slider" >}}

Two sources, next to the button:

| Source | What counts |
|--------|-------------|
| **Elements** | One point per element shown, at its current position |
| **Events** | One point per located event of the elements shown: a very active element weighs more |

Density follows what is shown: elements outside a filter or a query do not count. With temporal mode, the Events source only keeps the events of the chosen period, or those before the chosen instant (density builds up during playback).

The legend, bottom left, goes from **Low** to **High**. It offers:

- **Colours**: three ramps, violet → magenta, night blue → yellow, orange → brown;
- **Intensity**: lower it if everything saturates, raise it if everything stays pale;
- **Weigh per element** (Events source): an element with thousands of GPS points no longer dominates the map; its n events weigh √n together instead of n.

{{< hint info >}}
Colours are relative: the same shade does not match a fixed number of elements from one zoom level to another.
{{< /hint >}}

---

## Relief and basemaps

### Relief

The **Relief** group of the **Views** panel has two buttons, off by default:

- **3D mode** (globe): the map becomes a globe when zoomed out, the terrain gets relief and the view tilts to 45°. Off, the map is flat (Mercator projection).
- **Toggle 3D buildings**: from zoom 14, buildings are drawn as volumes, at their height.

{{< screenshot "map-3d.webp" "3D mode and 3D buildings on the Vieux-Port in Marseille" >}}

### Basemaps

The **Basemap** list of the **Views** panel offers:

| Basemap | Look |
|---------|------|
| **OpenFreeMap · Automatic** | Follows the app's light or dark theme (default) |
| **OpenFreeMap · Light** | Very plain, lets the elements stand out |
| **OpenFreeMap · Detailed** | Roads, relief and administrative boundaries easier to read |
| **OpenFreeMap · Dark** | Dark equivalent of the light basemap |
| **OpenFreeMap · High contrast** | Stronger contrasts, useful on a projector or in bright sunlight |
| **OSM** | Standard OpenStreetMap map (image tiles) |
| **Satellite** | Esri satellite imagery |

{{< screenshot "map-satellite.webp" "Satellite basemap over the port of Fos, with the zone drawn above" >}}

Tiles come from these providers' servers, and relief tiles (3D mode) from Amazon S3: the area you look at is known to them, as with any mapping site.

---

## Map settings

In map view, the **Views** tab of the side panel opens **Map display**. These settings belong to the device.

| Setting | Effect |
|---------|--------|
| **Basemap** | The basemap and its variant |
| **Relief** | **3D mode** and **Toggle 3D buildings** |
| **Density** | Heat map instead of markers, with its source |
| **Marker names** | Hide the names under the markers; a selected marker keeps its own |
| **Tag icons** | Show elements by their tag's icon, in place of the thumbnail (see [Tags and Properties]({{< relref "tags-properties" >}})) |
| **Links** | Hide all link lines |
| **Link labels** | Hide link labels (shown when **Links** is on) |
| **Show legend** | The dossier's legend, shared with the canvas; the pencil edits it |

The SVG export follows these settings: hidden names or links are left out.

---

## Temporal mode

The toolbar's **Temporal** button, present when elements are dated, moves the dossier through time, at a date or over a period. The bar is the same as on the canvas: see [Temporal Mode]({{< relref "temporal-mode" >}}).

Elements are dated by their events, their period and the date properties kept in the **Filters** panel (see [Filters and Views]({{< relref "filters-views" >}})). A dossier dated only by properties ("Start of facts") therefore has a temporal mode too.

Two buttons join the bar on the map:

- **Follow events** (crosshair): during playback, the map moves to each date's events before going on to the next one.
- The route icon (trace of past events): positions already passed stay as dots, in the element's colour; the path draws itself as playback goes on.

When several events fall at the same spot, a `+N` badge on the marker lists them ("3 events here").

---

## DataLake on the map

When the dossier's [DataLake]({{< relref "datalake" >}}) is open, the map shows its located rows along with the graph's: "21,000 in the DataLake · 12 in the graph", the second number counting the graph's located elements. The **Zone** button becomes **Selection**: it draws a zone to select the DataLake rows inside it ("In the zone: N"), without creating an element. Details in [DataLake]({{< relref "datalake#map" >}}).

---

## Toolbar

| Button | Action |
|--------|--------|
| **Search a place...** | Search for a place (Nominatim) |
| **Zone** and its arrow | Draw a zone: polygon, circle or square |
| **Temporal** | Turn temporal mode on or off (dated dossier) |
| **Selection** | Frame the view on the selected elements (non-empty selection) |
| Bin | **Delete selection** (non-empty selection) |
| Arrows | **Fit all elements** |
| Export | **Export to CSV** or **Export to SVG** |

---

## Exports

### CSV export

Toolbar export → **Export to CSV**: the located elements, one per line, sorted by name, with the columns `label`, `type`, `latitude`, `longitude`, `couleur`, `tags`.

### SVG export

Toolbar export → **Export to SVG**: the map as on screen (framing, zoom, groups, filters). When the dossier's legend is shown, it is drawn under the map.

- The **basemap** is embedded as an image, at screen resolution.
- **Zones**, **links** (colour, dashes, arrows), **markers**, **groups** and **labels** are vector: sharp in print, editable in Inkscape or Illustrator.
- The **basemap credits** (OpenStreetMap, OpenFreeMap, Esri) are written bottom right, as on screen: keep them if you share the map.
- In anonymous mode, no name is written; with media hidden, marker images are left out.

Temporal-mode event badges and unfolded elements without a location are not included.

### GeoJSON export

For a GIS (QGIS, ArcGIS), export the dossier: **Export** button in the dossier header, **GeoJSON** format (see [Export]({{< relref "../import-export/export" >}})).

| Content | Geometry |
|---------|----------|
| Located elements | Point |
| Zones | Polygon |
| Located events | Point or Polygon |
| Links whose two ends are located | LineString |

---

**See also**: [Temporal Mode]({{< relref "temporal-mode" >}}) | [Timeline]({{< relref "timeline" >}}) | [DataLake]({{< relref "datalake" >}})

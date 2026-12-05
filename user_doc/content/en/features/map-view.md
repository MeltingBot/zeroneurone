---
title: "Map View"
weight: 5
---

# Map View

Visualize your geolocated elements on an interactive 3D map.

{{< screenshot "map-view.webp" "Map view: geolocated elements, clusters and links" >}}

## Activate Map View

| Method | Action |
|--------|--------|
| Key **2** | Map mode |
| View button | Click on the map icon |

---

## Geolocate an Element

### From the Detail Panel

1. Select an element
2. **Location** section
3. Click to open the position picker
4. Search for an address or click on the map to place the marker
5. Confirm the position

The marker is draggable: drag it to adjust the position.

### Copy / Paste GPS Coordinates

The **Location** section shows the GPS coordinates (latitude, longitude), editable directly.

- **Copy**: the copy button next to "GPS coordinates" puts the coordinates on the clipboard as `latitude, longitude` (ready to paste into Google Maps, etc.).
- **Paste**: paste a `latitude, longitude` pair into either field — both fill in automatically. Separators (comma, semicolon, space) and cardinal points are recognized (`48.8566 N, 2.3522 E`).

Both actions are also available on the coordinates of each **event** of an element.

---

## Map Interactions

### Navigation

| Action | Result |
|--------|--------|
| **Drag** | Move the map |
| **Wheel** | Zoom |
| **Double-click** | Zoom in |
| **Right-click + drag** | Pitch (tilt) and rotation |

### Selection

| Action | Result |
|--------|--------|
| **Click marker** | Selects the element |
| **Shift+click / Ctrl+click marker** | Adds the element to the selection or takes it out |
| **Right-click marker** | The element's menu; with two elements selected, **Connect** links them |
| **Drag marker** | Moves the element's position |
| **Right-click on a link** | The link's menu: detail, reverse direction, select both ends, delete |
| **Right-click in a zone** | The zone's menu (edit shape, delete…), with **New element** and **Zone** there as well |
| **Right-click on the map** | **New element** located there, or a **Zone** to draw (polygon, circle, square); on the canvas it takes the free place nearest the centre |

---

## Place Search

The search field in the toolbar lets you locate a place on the map:

1. Type a place name or address
2. Press **Enter** or click the search icon
3. The map flies to the result with a temporary marker (8 seconds)

Search uses Nominatim (OpenStreetMap) and respects the interface language.

---

## 3D Mode

The map uses MapLibre GL JS with WebGL rendering. 3D mode is enabled by default.

### Globe

At maximum zoom-out, the map transforms into a 3D globe. The transition to classic Mercator projection is automatic when zooming in.

### 3D Terrain

Elevation data provides real terrain relief. Mountains, valleys and plains are visible when tilting the map.

### 3D Buildings

From zoom level 14, buildings are displayed as 3D volumes with their real height. Toggle this with the **Buildings** button of the **Views** panel (see [Map display](#map-display)).

### 3D Toggle

The **3D** button of the **Views** panel switches between:
- **3D mode**: globe, terrain relief, 45° pitch
- **2D mode**: classic flat map (Mercator projection)

---

## Marker Appearance

Markers reflect the appearance of elements:

| Property | Map Display |
|----------|-------------|
| **Color** | Marker color |
| **Shape** | Marker shape (circle, square, rectangle, diamond, hexagon) |
| **Image** | Thumbnail if element has an attachment |
| **Selection** | Accented border |

### Clusters

Nearby markers are automatically grouped. Click on a cluster to zoom and see individual markers.

The toolbar counter gives the number of located elements; with a filter or a query active, it says how many are kept ("598 / 1034 element(s) located").

---

## Density

The **Density** button of the **Views** panel replaces markers and clusters with a heatmap: it shows where elements concentrate. Links stay as thin lines, without labels or arrows.

Two sources:

| Source | What counts |
|--------|-------------|
| **Elements** | One point per element shown, at its current position |
| **Events** | One point per located event of the elements shown |

The density follows what is shown: elements outside the filters or the query do not count. With temporal mode, the Events source keeps only the events of the chosen period, or those before the chosen instant (the density builds up while playing).

The legend, bottom left, gives the colour scale and an **Intensity** slider: lower it if everything saturates, raise it if everything stays pale. In Events mode, **Weigh per element** keeps a very active element (thousands of GPS points) from dominating the map: its n events weigh √n together instead of n.

{{< hint info >}}
Colours are relative: the same colour does not stand for a fixed number of elements, from one zoom or one dossier to another.
{{< /hint >}}

---

## Links on Map

Links between geolocated elements are displayed as lines on the map.

- Links retain their color and style (solid, dotted)
- Directed links display an arrow
- Click on a link to select it

## Elements Without Location

A geolocated element directly linked to elements without location (no
coordinates, no located event) shows a dashed `+N` badge under its label.

- Click the badge to unfold these elements around the marker, joined by dashed
  lines; click again to fold them
- Click an unfolded element to open its details
- Beyond 12 elements, the last `+N` chip selects all the others
- Hidden or filtered-out elements are not counted; in temporal mode, only
  active links count

---

## Geographic Zones

Zones let you define areas on the map (surveillance perimeters, areas of interest, intervention sectors…).

### Create a Zone

The **Zone** button in the toolbar offers three shapes via a dropdown menu:

| Shape | Drawing |
|-------|---------|
| **Polygon** | Click to place each vertex, double-click or click on the first point to close |
| **Circle** | 1st click = center, move the mouse to adjust radius (displayed in real time), 2nd click = confirm |
| **Square** | 1st click = center, move the mouse to adjust size, 2nd click = confirm |

Press **Escape** to cancel drawing.

A Zone element is created with **Area** and **Radius** (for circles) properties.

### Edit a Zone

Double-click on a zone to enter edit mode, or choose **Edit shape** in its menu (right-click) or in the **Location** section of its detail (the map opens framed on the zone):

| Type | Edit Mode |
|------|-----------|
| **Polygon / Square** | Drag vertices to move them. Click on midpoints to add a vertex. |
| **Circle** | Four cardinal handles (N, E, S, W) allow resizing the radius by dragging. |

Click outside the zone to save. Press **Escape** to cancel.

### Move a Zone

Drag the zone's central marker to move it. The shape (polygon, circle, square) is preserved.

### Edit GeoJSON

The code icon next to **Edit shape**, in the **Location** section, opens the zone's GeoJSON as text.

For events with zones, a text editor allows copy/pasting GeoJSON from an external tool (QGIS, geojson.io…). Accepted formats: `Polygon` (Geometry, Feature or FeatureCollection).

---

## Base Maps

Three base maps are available in the **Basemap** list of the **Views** panel:

| Base Map | Description |
|----------|-------------|
| **OpenFreeMap** | Clean vector map, the default, with several rendering variants |
| **OpenStreetMap** | Standard raster map |
| **Satellite** | Satellite imagery (Esri) |

The same list offers the OpenFreeMap variants:

| Variant | Rendering |
|---------|-----------|
| **Automatic** | Follows the application's light or dark theme (default) |
| **Light** | Very restrained background, so your own elements stand out |
| **Detailed** | Roads, terrain and administrative boundaries are more legible |
| **Dark** | Dark counterpart of the light background |
| **High contrast** | Stronger contrasts, useful when projecting or in bright light |

---

## Map display

In map view, the **Views** tab of the side panel shows the map's settings, kept on this device:

| Setting | Effect |
|---------|--------|
| **Basemap** | The base map, and the variant for OpenFreeMap |
| **Relief** | 3D mode and 3D buildings |
| **Density** | Heatmap instead of markers, fed by the elements or by the events |
| **Marker names** | Hide the names under the markers; a selected marker keeps its own |
| **Tag icons** | Show the elements that have an icon as that icon, in a larger shape, in place of their thumbnail (see [Tags and Properties]({{< relref "tags-properties" >}})) |
| **Links** | Hide every link line |
| **Link labels** | Hide the link labels |
| **Show legend** | The dossier legend, shared with the canvas |

The SVG export follows these settings: hidden names or links are left out.

---

## Temporal Mode

Click **Temporal** to navigate through time, at a date or over a period. The bar is the same as on the canvas: see [Temporal Mode]({{< relref "temporal-mode" >}}).

Elements are dated by their events, their period and the date properties kept in the **Filters** panel (see [Filters and Views]({{< relref "filters-views" >}})). A dossier dated only by properties ("Start of facts") therefore has a temporal mode too.

---

## Toolbar

| Button | Action |
|--------|--------|
| **Search** | Search for a place (Nominatim) |
| **Temporal** | Enable/disable temporal mode |
| **Selection** | Zoom to selected elements |
| **Zone** | Draw a zone (polygon, circle or square) |
| **Fit** | Adjust view to see all markers |
| **Export** | Export the map as CSV or SVG |

---

## Exports

### CSV Export

Toolbar export icon → **Export to CSV**: the geolocated elements, one per row.

### SVG Export

Toolbar export icon → **Export to SVG**: the map as on screen (framing, zoom, clusters, filters). When the dossier legend is shown, it is drawn under the map.

- The **basemap** is embedded as an image, at screen resolution.
- **Zones**, **links** (colour, dashes, arrows), **markers**, **clusters** and **labels** are drawn as vectors: sharp in print and editable in Inkscape or Illustrator.
- The **basemap credits** (OpenStreetMap, OpenFreeMap, Esri) are written in the bottom right corner, as on screen: keep them if you share the map.
- In anonymous mode, no label is written; with media hidden, marker images are left out.

Temporal mode event badges and elements without a position are not included.

### GeoJSON Export

Menu **...** → **Export** → **GeoJSON**

Exports geolocated elements in a GIS-compatible format (QGIS, ArcGIS).

### Export Content

| Element | GeoJSON Format |
|---------|----------------|
| Geolocated elements | Point |
| Geographic zones | Polygon |
| Links (if both ends geolocated) | LineString |

---

**See also**: [Timeline]({{< relref "timeline" >}})

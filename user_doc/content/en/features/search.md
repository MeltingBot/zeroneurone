---
title: "Search"
weight: 8
---

# Search

Quickly find any element or link in your dossier.


{{< screenshot "search.webp" "Quick search (Ctrl+K)" >}}

## Quick Search

### Open Search

| Method | Action |
|--------|--------|
| **Ctrl+K** | Keyboard shortcut |
| **🔍** | Button in toolbar |

### Search

1. Type your search
2. Results appear in real-time
3. Navigate with ↑↓
4. Enter to select


---

## Indexed Content

Search covers:

| Field | Weight |
|-------|--------|
| **Label** | High |
| **Notes** | Medium |
| **Tags** | Medium |
| **Properties** | Normal |
| **Extracted text** | Normal |
| **Comments** | Normal |

{{< hint info >}}
**Extracted text**: Text content from PDF, DOCX, ODT and text files attached to elements is automatically indexed. See [Attachments - Text Extraction]({{< relref "attachments#text-extraction" >}}).
{{< /hint >}}

### Broad, Strict or Regex

Three buttons next to the search field set the search. The choice is remembered.

| Mode | Typos | Several words | Word start |
|------|-------|---------------|------------|
| **Broad** (default) | Allowed: "dupond" finds "Dupont" | Any one is enough | Accepted for every word |
| **Strict** | None | All must be present | Only for the last word typed |

Example: "jean martin" finds every Jean and every Martin in **Broad**, only Jean Martin in **Strict**.

### Regex

In **Regex** mode, the text typed is a JavaScript regular expression. Text between slashes (`/…/`) is a regex whatever the mode, and `/…/i` ignores case; without `i`, case counts. An invalid expression shows in red and finds nothing. An expression that is too slow (for instance `/(a+)+$/` on a long text) is stopped after 2 seconds, with the message **Expression too slow, stopped**: the application stays usable while it runs.

The expression is looked for in the original text of every indexed field (label, notes, tags, properties, comments, events, text extracted from attachments), not in the index: it finds what spans several words (`/Jean D/`) or punctuation (`/\d{2}\.\d{2}/`). Results are ranked by field: label, then tags, then the rest.

| Example | Finds |
|---------|-------|
| `/\b\d{9}\b/` | A 9-digit number (SIREN) |
| `/dupon[dt]/i` | Dupond, Dupont, DUPONT |
| `/@gmail\.com/` | A Gmail address |

---

## Replace

The **⇄** button right of the field opens a **Replace with…** row. Replacing applies to the **labels**, **notes** and **text property values** of elements and links; tags, events, comments and other property types (web link, date, number, country…) are left alone, as are DataLake references.

- **Scope**: the selection if there is one, otherwise the whole dossier. The row says which.
- **Whole word** (on by default): "Marc" leaves "Marcel" as it is.
- **Case**: match capitals; otherwise "marc" also replaces "MARC".
- **Replace all** first shows how many occurrences and items would change; a second click (or Enter) writes.
- **Ctrl+Z** undoes the whole replacement at once.

In **Regex** mode the expression sets whole words (`\b`) and case (`/…/i`) itself, and the replacement accepts `$1`, `$&` and `$<name>`. Example: `/^0(\d)/` replaced by `+33 $1`.

---

## Results

### Display

Each result shows:

- **Icon**: Type (element or link)
- **Label**: Element/link name
- **Context**: Extract of matching text
- **Tags**: First tags


### Actions

| Action | Result |
|--------|--------|
| **Click / Enter** | Selects and centers on canvas |
| **Ctrl+click** | Adds to selection |
| **Escape** | Closes search |

---

## Search Filters

### By Type

Prefix your search to target:

| Prefix | Search |
|--------|--------|
| `e:` | Elements only |
| `l:` | Links only |
| `t:` | By tag |

Examples:
- `e:dupont` → Elements containing "dupont"
- `t:suspect` → Elements with tag "suspect"

### By Property

Search by property:

- `prop:phone` → Elements having a "phone" property
- `prop:phone:555` → Value containing "555"

---

## History

Recent searches are remembered:


- Click on a recent search to relaunch it
- History is per dossier

---

## Performance

The index is rebuilt each time a dossier opens. On a large dossier, it is built in slices: the screen stays usable, and the activity bar shows **Indexing for search** until it ends. A search run meanwhile covers the part already indexed; the search window runs it again once the index is complete.

A word is found in under 20 ms on 10,000 elements with 50 properties. The start of an identifier (number, hash) can take 0.4 s when the dossier holds many unique values. Details in [Limits and performance]({{< relref "../reference/performance" >}}).

---

**See also**: [Filters and views]({{< relref "filters-views" >}})

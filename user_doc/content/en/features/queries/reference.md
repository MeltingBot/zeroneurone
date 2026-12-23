---
title: "ZNQuery Reference"
weight: 1
---

# ZNQuery language reference

This page describes the language in detail. To learn it step by step, start with [Getting started]({{< relref "_index" >}}); for ready-made examples, see the [recipes]({{< relref "recipes" >}}).

## Anatomy of a query

```
field operator value
```

A query is a condition, or several conditions combined with `AND`, `OR`, `NOT` and parentheses. It is evaluated **separately on each element and each link** of the dossier: those for which it is true form the result.

```
tag = "Personne" AND (confidence >= 70 OR source EXISTS)
```

### Writing rules

| Topic | Rule |
|-------|------|
| Keywords | `AND`, `OR`, `NOT`, `IN`, `EXISTS`, `WITHIN`… in upper or lower case |
| Field names | Case-insensitive: `Label`, `label` and `LABEL` are the same field |
| Unquoted field | Letters (accents included), digits, `_` and `.`: `Identité`, `from.tag`, `event.date` |
| Quoted field | Required as soon as there is a space, a hyphen or any other character: `"Numéro SIREN"`, `"Date de naissance"` |
| Spaces and line breaks | Free: a long query can span several lines |
| Comments | `--` until the end of the line |

```
-- unreliable companies
tag = "Société"
  AND confidence < 60   -- adjust the threshold
```

### Values

| Type | Writing | Examples |
|------|---------|----------|
| Text | In double quotes. `\"` for a quote, `\\` for a backslash | `"Jean Dupont"` |
| Number | Integer or decimal, may be negative | `70`, `3.14`, `-7` |
| Date | `YYYY-MM-DD`, no quotes | `2024-03-01` |
| Boolean | `true` or `false` | `has_geo = true` |
| Regular expression | Between slashes, with `MATCHES`; `i` after the closing one to ignore case | `/^[0-9]{9}$/`, `/delmas/i` |
| List | In parentheses, comma-separated, with `IN` | `("FR", "DE")` |

A date can also be written as the interface language shows it: `01/15/1982` in US English (month/day/year), `15/01/1982` in French (day/month/year). The separators `/`, `.` and `-` are accepted. In quotes, it is text.

An unquoted text value is an error: `tag = Personne` fails, `tag = "Personne"` works.

### Examples

```
tag = "personne"
label CONTAINS "bank"
label LIKE "jean martn"
confidence > 70
date >= 2024-01-01
tag = "entreprise" AND country = "FR"
(tag = "personne" OR tag = "entreprise") AND confidence > 50
NOT (tag = "archivé")
in_group = "Équipe A"
in_group NOT EXISTS
```

## Combining conditions

| Operator | Meaning |
|----------|---------|
| `AND` | Both sides must be true |
| `OR` | At least one side must be true |
| `NOT` | Negates the condition or group that follows |
| `( )` | Groups to force the order of evaluation |

**Precedence: `NOT`, then `AND`, then `OR`.** Without parentheses, `AND` binds tighter than `OR`, which often surprises:

```
tag = "Personne" OR tag = "Société" AND confidence > 80
```

reads `tag = "Personne"` **OR** (`tag = "Société"` AND `confidence > 80`): all people, plus reliable companies. To keep reliable people **and** companies, add parentheses:

```
(tag = "Personne" OR tag = "Société") AND confidence > 80
```

When in doubt, use parentheses: they cost nothing.

### Graph predicate: `WITHIN n HOPS OF`

Selects every element within **at most `n` links** of an element matching a **target sub-query**. Useful for neighbourhood exploration: "everything within 2 hops of a suspect".

```
WITHIN 2 HOPS OF tag = "suspect"
```

- The target is a parenthesized query for compound conditions: `WITHIN 1 HOPS OF (tag = "suspect" AND city = "Paris")`.
- `n` is a non-negative integer. Singular `HOP` is accepted. `WITHIN 0 HOPS OF …` matches exactly the target set.
- With `OF`, traversal is **undirected** (link direction is ignored). A link is kept when both of its endpoints are in range.
- Combines with other operators: `type = "element" AND WITHIN 2 HOPS OF tag = "suspect"`, or `NOT WITHIN 1 HOPS OF tag = "suspect"`.
- Authored in **text mode** (the visual builder shows it read-only), as are `PATH` and `SHARES CONTACT` below.

#### Direction, number of hops, links followed

```
WITHIN 2 HOPS FROM tag = "suspect"
WITHIN 2 HOPS TO tag = "suspect"
WITHIN 2..3 HOPS OF tag = "suspect"
WITHIN 2 HOPS OF tag = "suspect" VIA (label = "call")
WITHIN 1 HOPS FROM label = "A" VIA (date >= 2024-03-01 AND date < 2024-04-01)
```

- `FROM` follows the links' direction from the target (target → … → element); `TO` goes against it (element → … → target). A link in both directions, or without direction, is walked both ways.
- `2..3`: the elements whose **shortest** path to the target has 2 or 3 links. A direct neighbor is not "2 hops away", even through a detour.
- `VIA`: only the links matching the condition are followed (label, tags, date, properties). A compound condition goes in parentheses. A link is kept only if it matches it.

### Shortest path: `PATH`

```
PATH BETWEEN label = "A" AND label = "B"
PATH FROM label = "A" TO label = "B"
PATH BETWEEN tag = "suspect" AND tag = "bank" MAX 6 HOPS
PATH FROM label = "A" TO label = "B" VIA (date >= 2024-03-01)
```

- Finds the elements and links of **every shortest path** between each element of the first condition and each element of the second: when two intermediates link A to B with as many links, both are found.
- `BETWEEN … AND` ignores the links' direction; `FROM … TO` follows it.
- `MAX`: longest length, 4 links by default, 20 at most. A pair without a short enough path finds nothing.
- 1,000 pairs of start and end at most; beyond, nothing is found and a message says so.
- `VIA` as for `WITHIN`.

### Contact in common in time: `SHARES CONTACT`

```
SHARES CONTACT WITH label = "+33600000001" WITHIN 1h
SHARES CONTACT FROM label = "+33600000001" WITHIN 1h
SHARES CONTACT TO tag = "suspect" WITHIN 30min
tag = "Personne" AND SHARES CONTACT WITH tag = "suspect" WITHIN 2d
```

- Finds the elements with a contact in common with an element of the condition, within the given gap: for instance, those who called the same number as A within the hour.
- `FROM`: both links leave them towards the contact (they called it); `TO`: both come from the contact; `WITH`: whatever the direction.
- Gap in `min` (or `mn`), `h` or `d`. A link's date is its date, otherwise the start of its period; an undated link does not count.
- It needs **one dated link per call**. Call records imported with the called number as a *pivot* give one undated link per pair of numbers: `SHARES CONTACT` finds nothing there, and a `VIA` on dates follows none of them. Import them with **Each row creates** = *a link* (From, To, Start date).
- Under each element found, the DataLake list and the results table say why: the contact in common, the two dates and their gap (`via +33600000021: +33600000001 03/12 18:00, +33600000023 03/12 18:20, gap 20 min`), the three closest matches at most.
- The links of the matches are found too. Neither the contact in common nor the starting element are; the canvas filter, which highlights both ends of the links found, shows them nonetheless.
- 1,000 starting elements at most on the DataLake.

---

## Available fields

### System fields

| Field | Type | Description |
|-------|------|-------------|
| `label` | text | Element or link name |
| `_id` | text | Internal id of the element or link, shown at the foot of the Detail panel (a click copies it); a property named "id" stays queryable as `id` |
| `notes` | text | Associated notes |
| `tag` | text | Tags (matches if at least one tag matches) |
| `confidence` | number | Confidence level (0-100) |
| `evaluation` | text | Full grading (e.g. `"B2"`) |
| `evaluation.source` | text | Source reliability code (e.g. `"B"`) |
| `evaluation.info` | text | Information accuracy code (e.g. `"2"`) |
| `evaluation.scale` | text | Grid of the grading (`"europol"` or `"admiralty"`) |
| `source` | text | Information source |
| `date` | date | Element date |
| `date.start` | date | Date range start |
| `date.end` | date | Date range end |
| `created` | date | Creation date |
| `updated` | date | Last modification date |
| `type` | text | "element" or "link" |
| `has_geo` | boolean | Has geo coordinates |
| `group` | boolean | Is a group |
| `in_group` | text | Name of the group holding the element, and of the groups around that one |
| `country` | text | Country (properties of type country) |

### Link fields

| Field | Type | Description |
|-------|------|-------------|
| `from.label` | text | Source element label |
| `from.tag` | text | Source element tags |
| `to.label` | text | Target element label |
| `to.tag` | text | Target element tags |
| `directed` | boolean | Directed link |

### Event fields

Elements can contain **events**. The `event.*` fields use **ANY** semantics: an element matches if at least one of its events satisfies the condition.

| Field | Type | Description |
|-------|------|-------------|
| `event.date` | date | Event date |
| `event.date.end` | date | Event end date |
| `event.label` | text | Event label |
| `event.description` | text | Description |
| `event.source` | text | Event source |
| `event.geo` | boolean / geo | Geolocated event |
| `event.confidence` | number | Event confidence (0-100) |
| `event.evaluation` | text | Event grading (e.g. `"B2"`) |
| `event.evaluation.source` | text | Source code of the grading |
| `event.evaluation.info` | text | Information code of the grading |

These four fields read the [event's grading]({{< relref "evaluation" >}}); they take precedence over an event property with the same name.

### Geographic fields

| Field | Type | Description |
|-------|------|-------------|
| `geo.lat` | number | Latitude |
| `geo.lng` | number | Longitude |
| `event.geo.lat` | number | Event latitude |
| `event.geo.lng` | number | Event longitude |

### Custom properties

Any user-defined property name can be used as a field, accents included (`Identité = "SFR"`). An element may carry the same property several times (after a merge, say three "Identité"): a condition holds when **one** of the values meets it, and `!=` holds when **none** is equal, so `Identité != "SFR"` leaves out an element holding "SFR" among its values. The same goes for tags.

If the name contains spaces or special characters, wrap it in double quotes:

```
"SIREN Number" MATCHES /^[0-9]{9}$/
city = "Paris"
```

A [property's grading]({{< relref "evaluation" >}}) is read by adding a suffix to its name: `.confidence`, `.evaluation`, `.evaluation.source`, `.evaluation.info`.

```
Phone.evaluation.source = "A"
"SIREN Number.confidence" >= 70
Phone.evaluation NOT EXISTS
```

A property actually named "Phone.evaluation" still wins over the suffix.

---

## Operators

### Comparison

| Operator | Description | Types |
|----------|-------------|-------|
| `=` | Equal (case-insensitive for text) | all |
| `!=` | Not equal | all |
| `>` | Greater than | number, date |
| `<` | Less than | number, date |
| `>=` | Greater than or equal | number, date |
| `<=` | Less than or equal | number, date |

### Text

| Operator | Description |
|----------|-------------|
| `CONTAINS` | Contains the substring |
| `STARTS` | Starts with |
| `ENDS` | Ends with |
| `LIKE` | Approximate: case and accents ignored, each word must resemble a word of the field or be its beginning (about 1 typo per 5 letters, words of 3 letters or less exact) |
| `MATCHES` | Regular expression |

### Set membership

| Operator | Syntax | Description |
|----------|--------|-------------|
| `IN` | `field IN ("a", "b", "c")` | Field matches one of the listed values |

```
tag IN ("person", "company", "organization")
country IN ("FR", "DE", "ES")
```

### Existence

| Operator | Description |
|----------|-------------|
| `EXISTS` | Field exists and is not empty |
| `NOT EXISTS` | Field does not exist or is empty |

### Geographic

| Operator | Syntax | Description |
|----------|--------|-------------|
| `NEAR` | `geo NEAR lat,lng radius` | Proximity (Haversine distance) |
| `INSIDE` | `geo INSIDE (lat lng, lat lng, …)` | In a zone (3 vertices at least) |

The radius is expressed in **km** or **m**:

```
geo NEAR 43.3,5.4 200km
geo NEAR 48.85,2.35 500m
event.geo NEAR 43.3,5.4 50km
geo INSIDE (48.85 2.35, 48.86 2.35, 48.86 2.36)
```

## Queries on the DataLake

When the query aims at the DataLake (the panel's **DataLake** button, then **Execute** or **Ctrl+Enter**), it reads its elements, or its links
with `type = "link"`. A link query holds a period (`date`) or a place (`NEAR`, `INSIDE`).

- `label` reads the link's label or its type (`label = "message"`).
- A link is near a place by its own position when it has one; otherwise by a GPS position of its device in the
  place, within the time **margin** written after the radius or the zone (10 min by default):

```
type = "link" AND label = "message" AND from.label = "Phone A" AND geo NEAR 48.8566,2.3522 500m 10min AND date >= 2024-03-12 AND date < 2024-03-13
type = "link" AND geo INSIDE (48.85 2.35, 48.86 2.35, 48.86 2.36) 30min
```

The **Guided** mode (What, Who, Where, When) builds these queries without writing them; the query it makes is
shown and copied.

**Group by** (the bar chart button, next to the pencil, once the query is done): choose a field (`tag`, `label`, `source` or a property); the list gives its values among the elements found, the most frequent first (50 at most), with how many elements carry each one and the number of different values. It is a `GROUP BY … COUNT`: counted through the field's index, without reading the elements; the index is built the first time, as for a query. Values are grouped as the query compares them: case aside ("Lyon" and "LYON"), and a number with its text (30007 and "30007"); a group's number is therefore what a click on its value finds. An element carrying a list counts for each of its values. A click on a value adds `AND field = "value"` to the query. Past 200,000 different values (an identifier), nothing is grouped. For sums or averages, export the DataLake as Parquet and use DuckDB.

The graph predicates (`WITHIN`, `PATH`, `SHARES CONTACT`) follow the DataLake's links, from caller to callee. On the DataLake:

- `VIA` accepts link dates only (`date >= …`, `date < …`, joined by `AND`); any other condition is refused;
- `PATH` and `SHARES CONTACT` find elements only, not links;
- `PATH` accepts 1,000 pairs of start and end at most, `SHARES CONTACT` 1,000 starting elements.

{{< hint info >}}
The margin, `INSIDE` and the search through the GPS track belong to the DataLake: a ZN that does not know them
refuses the query.
On the graph, a link query by place finds little, as its links have no position.
{{< /hint >}}

---

## Behaviours to know

The cases that surprise most often, with what actually happens. All examples were checked on the sample dossier from [Getting started]({{< relref "_index" >}}).

### Scope: the current tab

In a tab, the query covers **the elements of that tab** and the links between them; it runs again when you switch tabs. On the sample dossier, `created >= 2020-01-01` returns 20 elements and 23 links in **All**, but 8 elements and 8 links in the "Flux financiers" tab. Active filters work the same way. See [Canvas tabs]({{< relref "canvas-tabs" >}}).

### Elements and links

The query applies to both. A link has a label, notes, a confidence, a source, dates, tags and properties, like an element; it has no geolocation and no events.

| Query | Result on the sample dossier |
|-------|------------------------------|
| `confidence >= 70` | 5 elements **and** 5 links |
| `type = "element" AND confidence >= 70` | 5 elements |
| `type = "link" AND confidence >= 70` | 5 links |

### Missing field

When the field does not exist on the element (no `Rôle` property, no coordinates, no date), **every condition is false**, except two:

- `field NOT EXISTS` is true;
- `field != value` is true.

Hence this classic trap: `Rôle != "Suspect"` does not mean "has a role other than suspect" but "is not a suspect", including everything with no role. On the sample dossier it returns 18 elements and 23 links. For "a role is set, other than suspect":

```
Rôle EXISTS AND Rôle != "Suspect"
```

### Multi-valued fields

Tags, `in_group`, `country` and properties that appear several times (after a merge, for instance) carry several values. A condition is true when **any** of them satisfies it. For `!=` it is the opposite: true when **none** is equal.

### Case, accents and approximation

| Operator | Case | Accents |
|----------|------|---------|
| `=`, `!=`, `IN` | Ignored | Count: `"Societe"` does not find `Société` |
| `CONTAINS`, `STARTS`, `ENDS` | Ignored | Count |
| `LIKE` | Ignored | Ignored, with typo tolerance |
| `MATCHES` | **Respected**, ignored with `/i` | Count |

`MATCHES` uses JavaScript regular expressions. One flag only: `i`, right after the closing slash, ignores case (`/delmas/i` finds `Delmas` and `DELMAS`). To put a slash in the pattern, escape it with a backslash: `/a\/b/`. Its time stays proportional to the length of the text: no pattern can freeze the page. **Back references** (`(a)\1`, `\k<name>`) and **lookahead or lookbehind** (`(?=…)`, `(?!…)`, `(?<=…)`, `(?<!…)`) are not supported: such a pattern, like an invalid expression, shows an error under the query, which is not run. The same rule applies to the graph and to the DataLake.

### Dates

- `date = 2024-03-19` compares the **day** only, time ignored.
- `>`, `<`, `>=`, `<=` compare the instant; a date without a time is midnight, local time.
- For an element or a link, `date` is its date, or failing that the **start** of its period (`date.start`). An element with neither date nor period has no `date`.
- `created` and `updated` are the creation and last modification dates.
- A date-type property compares the same way.

### Events

`event.*` fields test an element's events with **"at least one"** logic: `event.date >= 2024-04-01 AND event.label = "Dépôt"` is true if the element has one event meeting both conditions **or** two different events each meeting one. There is no way to bind two conditions to the **same** event.

{{< hint warning >}}
Links have no events: every `event.*` condition is false on a link.
{{< /hint >}}

### Geography

`geo NEAR lat,lng radius` compares with the element's point (the centre for an area). `event.geo NEAR …` compares with geolocated events. An element with no coordinates is never "near" anything. The radius is in `km` or `m`; without a unit it is in kilometres.

## Errors

When the query is invalid, the panel shows a message under the editor and **does not apply the query**: the old result disappears until the text is correct.

| Message | Usual cause |
|---------|-------------|
| `Expected value, got IDENTIFIER 'x'` | Text value without quotes |
| `Expected value, got EOF ''` | Query stopped after the operator |
| `Expected field name, got EOF ''` | Query stopped after `AND`, `OR` or `NOT` |
| `Expected operator after field 'x'` | Operator missing or misspelt after field `x` |
| `Unexpected character: '['` | `IN [...]`: lists are written with parentheses |
| `Unterminated string` | Closing quote missing |
| `Unexpected token ')'` | Extra or misplaced parenthesis |
| `Expected a number of hops after WITHIN` | `WITHIN HOPS OF …`: the number is missing |
| `Expected 'HOPS' after the hop count` | `WITHIN 2 OF …`: `HOPS` is missing |

A field that exists nowhere is not an error: the query is valid, it just finds nothing. A typo in a property name therefore gives zero results with no message. Autocompletion avoids the pitfall.

## What ZNQuery does not do

ZNQuery selects, it does not compute:

- **no sorting or counting**: "elements that have more than five links" is a job for [Insights]({{< relref "graph-analysis" >}});
- **no comparison between two fields**: `date.end > date.start` does not exist, a value is always a constant;

---

**See also**: [Getting started]({{< relref "_index" >}}) | [Recipes]({{< relref "recipes" >}}) | [Results and integrations]({{< relref "results" >}})

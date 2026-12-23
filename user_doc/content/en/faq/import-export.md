---
title: "Import, export and plugins"
weight: 4
---

# Import, export and plugins

Getting your data in and out, and extending ZeroNeurone.

---

## Import / Export

### What format for backup?

**ZIP**. It includes everything: metadata AND attached files. Other formats (JSON, CSV) are for interoperability, not backup.

### I have an Excel, does it work?

Yes. Import your `.xlsx` (or LibreOffice's `.ods`) directly. If the columns are ZeroNeurone's own, everything lands as is; otherwise a wizard lets you map each column to a field. Only the old `.xls` (Excel 97-2003) has to be saved as `.xlsx` first. Details in [Import]({{< relref "/import-export/import#spreadsheet-xlsx-ods" >}}).

### What about my other tools?

Good chance it works:

| Tool | How |
|------|-----|
| Gephi | **GraphML** or **GEXF** export, back via GEXF or Gephi Lite |
| i2 Analyst's Notebook | **ANX** and **ANB** import, **ANX** export: round trip included |
| QGIS | **GeoJSON** export: points and lines with all their properties |
| Obsidian | A vault with one note per element |
| Mermaid | A diagram to paste into your wiki |
| STIX | STIX 2.1 bundles, for cyber threat intelligence enthusiasts |

And also Excalidraw, OSINT Industries, GEDCOM, French FEC accounting files... The full list is in [Import]({{< relref "/import-export/import" >}}) and [Export]({{< relref "/import-export/export" >}}). It's a long one.

### What does the HTML report do exactly?

A **self-contained HTML file** with your report and an interactive SVG graph. No need for ZeroNeurone to view it. On the menu:

- Search (Ctrl+K) with keyboard navigation
- Tag filtering via popover
- Images embedded in graph shapes
- Reversible layout (report on left or right)
- Resizable columns between report and graph
- Table of contents, light/dark theme, Markdown export

All in a single file. Email it, it just works.

### Can ZIP export be encrypted?

Yes. When at-rest encryption is enabled, ZIP exports can be password-protected (`.znzip` format). The recipient will need the password to open it.

---

## Plugins

### Does ZeroNeurone have plugins?

Yes. A slot-based extension system. Plugins can add tabs, context menu entries, keyboard shortcuts, export/import hooks, and more. Zero overhead when no plugins are installed.

On the security side: a plugin error never crashes the application, but a plugin has access to your dossier data. Only install plugins you trust.

### How do I install a plugin?

Drop the `.js` file and its `manifest.json` in the `dist/plugins/` folder. For Docker, copy them to `plugins/` before building. No marketplace, no store — it's a file, you drop it, it works.

### I've heard about OneNeurone?

That's the AI plugin for ZeroNeurone. **OneNeurone** adds an intelligent assistant to your dossier: chat with the graph in context, entity and relationship extraction (NER), report generation in 5 registers (judicial, intelligence, corporate, journalistic, CERT), pattern and anomaly detection, and cross-dossier analysis.

Philosophy: **"The Neurone suggests, the analyst decides."** It never modifies the graph directly, no data is sent without your explicit action, and it works 100% offline with Ollama or LM Studio. Multi-provider: Ollama, LM Studio, Anthropic, OpenAI, Mistral, right in the browser (WebLLM), or custom endpoint.

Remove it, and ZeroNeurone works exactly the same. It's a plugin, not a dependency.

And it's open source, under the EUPL-1.2 licence, like ZeroNeurone: the code is on [GitHub](https://github.com/MeltingBot/oneneurone).

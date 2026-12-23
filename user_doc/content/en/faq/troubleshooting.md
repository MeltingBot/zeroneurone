---
title: "Troubleshooting and support"
weight: 6
---

# Troubleshooting and support

When things get stuck, what's coming, and where to ask for help.

---

## When Things Don't Work

### The app won't load

1. **Ctrl+Shift+R** (hard refresh)
2. **F12** → Console → look at red errors
3. Try another browser

If nothing works, it might be us. Open an issue.

### I lost my data

If you cleared the browser cache... it's gone. For good.

That's why we insist on regular ZIP exports. We don't judge, we sympathize.

### PNG export is weird

- Canvas too zoomed? Zoom out.
- Try a lower resolution (1x instead of 4x)
- Elements far from center might be cut off

### Attached files don't display

- Is the file in the list?
- Some formats don't have preview (but download works)
- Try re-downloading to check it's not corrupted

### CSV import crashes

Checklist:
- UTF-8 encoding? (Excel likes to use something else)
- `type` and `label` columns present?
- Download our CSV template and compare

---

## The Future

### Mobile version?

No app, but a **mobile companion**: open a shared dossier in your phone's browser, nothing to install. In the field, a photo, note or position goes straight into the dossier; you can also browse elements, the map and the timeline, tweak notes, tags and properties, and comment. Actual analysis remains a big-screen affair. The dossier must be shared in **asynchronous mode**, then you scan the QR code. Details in [Mobile companion]({{< relref "/features/mobile-companion" >}}).

### An API?

No either. ZeroNeurone runs entirely in your browser. No backend = no API.

### What if I want a feature?

Open an issue on GitHub. We read everything. We don't promise anything, but we read everything.

---

## Support

### Bug?

[GitHub Issues](https://github.com/MeltingBot/zeroneurone/issues). Describe what happened, what you expected, and if possible a screenshot.

### I want to contribute

The code is on GitHub, PRs are welcome. Read CONTRIBUTING.md first.

### I still have questions

- This doc (you're here)
- GitHub issues (often someone already asked)
- GitHub discussions (for open questions)
- [The *Oscar Zulu* Discord](https://discord.gg/WrWZq9QY6d)


We do our best to answer. Not in real-time, but we answer.

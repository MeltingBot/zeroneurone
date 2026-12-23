---
title: "Data Storage"
weight: 2
---

# Data Storage

How ZeroNeurone stores your data locally.

## Storage Architecture

ZeroNeurone uses three kinds of browser storage:

| Technology | Usage | Data |
|------------|-------|------|
| **NeuroneDB** (in OPFS) | One database per migrated dossier, and per shared DataLake | Elements, links, views, reports, tabs, saved queries, comments, DataLake |
| **IndexedDB** | Database | Dossier list, settings, tag sets, plugin data; content of dossiers not yet migrated |
| **OPFS** | File system | Attached files (images, PDFs) |

## New dossier storage

Since version 3, each dossier can have its own database (NeuroneDB, in OPFS), encrypted with your key when encryption is on. The DataLake (mass-imported data) exists only in this storage.

### Existing installation

- At the first start, a window offers to migrate every dossier to NeuroneDB, after a full backup (ZIP file).
- **Later**: nothing changes. Your dossiers stay in the former storage, and new dossiers go there too. The window does not come back on its own: the **NeuroneDB migration** button on the home page opens it again.
- **One dossier only**: its card's menu, **Migrate to NeuroneDB**. The other dossiers do not change.
- The window shows the space needed and the space free. Without enough space, the migration is refused before any copy: the dossier stays in the former storage, as it was. During the migration, a dossier briefly takes twice its space (the old copy and the new one).
- An icon on its card marks a dossier of the former storage. It has no DataLake: the mass import offers to migrate it first. A ZIP that holds a DataLake asks the same question when imported; without the migration, the graph is imported without the DataLake.

### New installation

With no data at all in the former storage, everything goes straight to the new one, without a question.

### Going back to an earlier version

The migration is final: a migrated dossier does not go back to the former storage. A version 2 of ZeroNeurone still opens its graph, but without its saved queries or its DataLake, and its card on the home page shows 0 elements. To go back without loss, keep the backup made before the migration.

### One dossier, one tab

A migrated dossier opens in only one tab at a time. Opened in a second tab, it is refused there with a message and an **Open here** button: the tab that held it goes back to the home page once its last changes are saved, and the dossier opens in the new tab. During an import, an export, a long computation or a shared session, it keeps the dossier: the new tab says so. Two different dossiers open in two tabs without any problem.

### Private browsing

Safari and Firefox refuse OPFS in private browsing. ZeroNeurone then keeps every dossier in the former storage, without a DataLake: the DataLakes tab and mass import are not offered, and no migration is asked. Attached files, also kept in OPFS, cannot be added. Everything goes when the window closes: export the dossier before closing it.

This fallback only applies to a storage with no NeuroneDB base, which a private window always is. If OPFS becomes unavailable after dossiers were migrated, opening them fails with a message: they are never shown empty.

---

## IndexedDB (Dexie.js)

### Tables

| Table | Content |
|-------|---------|
| `dossiers` | Dossier list and settings |
| `assets` | Attached files' metadata |
| `elements`, `links`, `views`… | Content of a dossier in the former storage only |

The `zeroneurone-storage` database tells which NeuroneDB database holds each migrated dossier.

### Inspection

In browser DevTools:

1. **F12** → **Application** tab
2. **IndexedDB** → **zeroneurone**

NeuroneDB databases are in the origin's file storage (OPFS), folder `neuronedb/`. Their content is not readable in DevTools.


---

## OPFS (Origin Private File System)

### Structure

```
/
├── dossiers/
│   └── {dossier id}/
│       └── assets/
│           ├── {sha256-hash}.{ext}
│           └── ...
└── neuronedb/
    └── ...          (databases of dossiers and shared DataLakes)
```

### Deduplication

Files are stored by their SHA-256 hash: within one dossier, an identical file is stored only once.

---

## Quotas and Limits

### Browser Limits

| Browser | Approximate Quota |
|---------|-------------------|
| Chrome | 60% of disk space |
| Firefox | 50% of disk space |
| Safari | 1 GB by default |
| Edge | 60% of disk space |

### Check Usage

```javascript
// In browser console
navigator.storage.estimate().then(console.log)
```

---

## Persistence

### Persistent Storage

ZeroNeurone requests data persistence:

```javascript
navigator.storage.persist()
```

This prevents the browser from deleting data under memory pressure.

### Check Status

```javascript
navigator.storage.persisted().then(console.log)
```

---

## Backup

### Regular Export

{{< hint warning >}}
**Important**: Regularly export your dossiers as ZIP to have an external backup.
{{< /hint >}}

### Loss Risks

Data can be lost if:

- Browser cache cleared
- Browser uninstalled
- Private browsing mode
- Some system cleaners

---

## Privacy

### 100% Local

- ✅ Data stored only on your machine
- ✅ No remote server
- ✅ Works offline
- ✅ No telemetry

### Explicit Sharing

Data only leaves your machine through:

- Manual export (ZIP, JSON, etc.)
- Copy-paste
- Screenshot

---

## At-Rest Encryption

ZeroNeurone can encrypt the dossiers' data with a password.

### Activation

Click the lock icon (home page) to enable, change, or disable encryption.

### What Is Encrypted

When encryption is active, these are encrypted: the NeuroneDB databases of dossiers and shared DataLakes, the IndexedDB tables of dossiers in the former storage, and OPFS attached files. Data is only readable after entering the password at startup.

### DevTools Inspection

For a dossier in the former storage, record fields in IndexedDB appear as `__zn_enc__:...` in DevTools — this is normal.

### Session Lock

The `Alt+L` shortcut locks the session without closing the browser. Data becomes unreadable until the next unlock.

**See also**: [At-Rest Encryption]({{< relref "../features/encryption" >}})

## Troubleshooting

### Corrupted Data

If the application doesn't load:

1. **F12** → **Console**: Check errors
2. **Application** → **Clear site data**: Reset (⚠️ loses data)

If only one dossier's database is unreadable, opening it offers **Try to recover the DataLake** (what is still readable is copied into a new database, with a report) or **Start again from an empty base** (the graph comes back; the DataLake, saved queries and views are lost).

### Insufficient Space

1. Purge the dossiers' history: **Storage** window → **Maintenance** (see [Storage and maintenance]({{< relref "maintenance" >}}))
2. Delete unused dossiers
3. Delete large attached files
4. Export as ZIP then delete the dossier

### Migration

To change browser or machine:

1. Export all dossiers as ZIP
2. Install on new browser
3. Import the ZIPs

---

**See also**: [Export]({{< relref "../import-export/export" >}})

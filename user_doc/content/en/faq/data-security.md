---
title: "Data and security"
weight: 1
---

# Data and security

Where your data goes, how to back it up, encrypt it, make it disappear on time, and hide it during a demo.

---

## Where your data lives

### Where does my data go?

Nowhere. It stays in your browser. No server, no cloud, no "we analyze your data to improve our services". Your dossiers are your business.

Technically:
- Dossiers → one NeuroneDB database per dossier, in OPFS (a local file system)
- Attached files → OPFS
- Dossier list and settings → IndexedDB (a database in your browser)

Details in [Data storage]({{< relref "/reference/data-storage" >}}).

### And the map, who does it talk to?

To the tile providers (OpenFreeMap, OpenStreetMap, Esri for satellite, and Amazon S3 for relief in 3D mode): they know which area you are looking at, like any map site. Your elements do not leave.

The map's **place search** is another matter: the text you type goes to Nominatim (OpenStreetMap). For a sensitive address, type its coordinates in **Location** instead. See [Map View]({{< relref "/features/map-view#searching-for-a-place" >}}).

### What is the NeuroneDB migration?

Since version 3, each dossier can have its own database, NeuroneDB. Only it can hold a DataLake (data imported in bulk). On first launch, ZeroNeurone offers to migrate your dossiers, after a ZIP backup. **Later** changes nothing. Details are in [Data storage]({{< relref "/reference/data-storage" >}}).

### My dossier is refused in a second tab?

Expected: a migrated dossier opens in only one tab at a time. **Open here** takes it over: the other tab saves and goes back to the home page. In the middle of an import, an export or a shared session, it keeps the dossier.

### And in private browsing?

It works, but without DataLake or attachments: Safari and Firefox refuse file storage there. And everything is gone when the window closes: export first.

### How do I backup then?

**ZIP export** via the menu. It's your lifeline. Do it regularly. We can't stress this enough.

Can't be bothered to go dossier by dossier? Home page **hard drive** icon → **Backup** → **Export all**. One ZIP, everything in it.

### Can I sync between my PC and laptop?

Not automatically. We're local-first, not cloud-first. The workflow:

1. ZIP export on machine A (or **Export all** to move house in one go)
2. Transfer (USB drive, email, carrier pigeon...)
3. ZIP import on machine B (nothing gets overwritten, promise)

Or use [collaboration]({{< relref "/features/collaboration" >}}) to work together in real-time.

### ZeroNeurone is getting fat, is that normal?

A bit. Each dossier remembers everything you moved, tweaked, deleted. And older versions stored every attached file twice. It adds up.

Diet plan: **hard drive** icon → **Maintenance** → **Purge all**. Content doesn't move a pixel, only the dead weight goes. Shared dossiers are exempt. The details are in [Storage and maintenance]({{< relref "/reference/maintenance" >}}).

A file nothing uses anymore is erased from the browser. It stays listed as long as an undo (Ctrl+Z) can still bring it back, or in a shared dossier: dossier panel → **Retention** → **Unused files**, to restore it or erase it for good.

---

## Encryption

### Is it encrypted?

Yes, if you want it. ZeroNeurone offers **at-rest encryption** for all your local data:

- **AES-256-GCM** for the dossiers' data (NeuroneDB databases, and IndexedDB for the former storage)
- **XSalsa20-Poly1305** for attached files (OPFS)
- **PBKDF2-SHA256** with 600,000 iterations to derive the key from your password

Enable it from the lock icon on the home page. Once activated, your data is unreadable without the password.

**Never refresh the page during activation, deactivation, or password change.** The operation encrypts/decrypts all your data one by one. Interrupting it can permanently corrupt your data. Wait for it to finish — it may take a while on large dossiers.

### What if I lose my encryption password?

Your data is gone. No "forgot password", no backdoor, no "contact support". That's the price of real security. Make a ZIP export **before** enabling encryption, and keep it safe.

### What about quantum computers?

ZeroNeurone uses no "post-quantum" (PQC) algorithm, and your data doesn't need one:

- **At-rest encryption and collaboration**: symmetric encryption only (AES-256-GCM, XSalsa20-Poly1305). A quantum computer can't break it: a 256-bit key keeps the equivalent of 128 bits of security, out of reach. The weak link is still your password: make it long.
- **Collaboration key**: it lives in the share link, never sent to the server nor negotiated by a key exchange. The weak point is the channel that carries the link: messaging apps and email are usually not post-quantum. Someone who records that message today could one day extract the key from it and read the session. For a sensitive dossier, hand the link over in person or through a post-quantum channel (recent Signal, iMessage).
- **Two uses are not post-quantum**: the signature (Ed25519) that keeps writing for holders of a write link, and the mobile companion's lock key (ECDH P-256). The first could at worst let someone forge a write right, not read your data. The second protects shares that never leave the phone.

### What's WebAuthn PRF?

You can unlock your encrypted dossiers with a **hardware security key** (YubiKey, for example) instead of typing your password. That's FIDO2 Level 3 for the connoisseurs.

You can register multiple keys and manage them from the encryption settings. The password always remains available as a fallback.

### How does auto-lock work?

You can configure an **inactivity timeout** (5, 15, 30, or 60 minutes). If you don't touch anything for that long, the dossier locks automatically. You'll need to re-enter the password (or use your security key) to continue.

You can also lock manually with **Alt+L**. Handy when you're getting coffee and don't trust your colleagues.

---

## Retention, sharing and demos

### What's data retention?

You can set a **retention period** per dossier (in days). On expiration, four policies are available:

| Policy | Effect |
|--------|--------|
| Warning | A reminder is shown, that's it |
| Read-only | The dossier is locked for viewing only |
| Proposed deletion | You're prompted to delete |
| Permanent redaction | All text content is **irreversibly** replaced with masking characters |

Permanent redaction means business. The graph structure survives, but no readable content remains. That's the point.

In collab, the duration, policy, starting point and closure are synced between all participants.

### Can I close a dossier?

Yes: Detail panel ▸ **Dates** ▸ **Close**. The dossier becomes read-only until you reopen it, and retention can count from the first closure. See [Closure and Retention]({{< relref "/features/retention" >}}).

### Can I share a dossier without the names?

Yes: in the export window, check **Redact** (at the bottom). Labels, notes, sources, properties, locations and attached files are removed from the export, in every format; the graph structure, dates and tags stay. Your dossier is not changed. See [Redacted Export]({{< relref "/import-export/export#redacted-export" >}}).

### I'm giving a demo, can I hide some dossiers?

Yes: **⋯** menu of the card → **Hide in discreet mode**, then the eye in the header (**Discreet mode**). Hidden dossiers become grey bars, with no name or dates, and the search no longer finds them. It works for shared DataLakes too. The setting stays on this device: it goes neither into an export nor into a collab session. A hidden dossier you open shows in full, though. See [Discreet mode]({{< relref "/getting-started/first-investigation#discreet-mode" >}}).

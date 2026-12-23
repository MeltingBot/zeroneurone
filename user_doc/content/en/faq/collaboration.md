---
title: "Collaboration"
weight: 5
---

# Collaboration

Working on one dossier with several people.

### How does collab work?

Real-time, encrypted, no account:

- **Secure WebSocket** for instant sync
- **AES-256-GCM** so nobody reads your data (not even us)
- **CRDT** to merge edits without conflict
- **Shared cursors** to see who's doing what

### Do I need a server?

Yes, a relay. The project provides one: `wss://sync.zeroneurone.com`. Paste it once into **Share** → **Sync server**, and off you go. Your guests get it with the link. Rather run your own? It can be self-hosted, see [Collaboration]({{< relref "/features/collaboration" >}}).

### Is it really secure?

The encryption key is in the URL, after the `#`. This fragment is never sent to the server (it's a web standard). The server sees encrypted bytes passing through, period.

### Can we discuss an element without touching its notes?

Yes, with **comments**: a dedicated section in the detail panel of an element or a link. A badge on the canvas flags the ones awaiting an answer, and you mark them resolved once settled. Notes stay clean, the discussion has its own place.

### How many people max?

Technically, no limit. Practically, beyond 10 it can get confusing. But it works.

### Can I work offline during a shared session?

Yes. Your edits are stored locally. Reopen the dossier once you're back online, it finds the session on its own.

### Do attached files follow?

Yes, up to **50 MB** per file. Beyond that, it stays with you. Above 10 MB, grab a coffee.

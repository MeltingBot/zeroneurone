---
title: "Collaboration"
weight: 5
---

# Collaboration

Travailler à plusieurs sur un même dossier.

### Comment ça marche la collab ?

Temps réel, chiffré, sans compte :

- **WebSocket sécurisé** pour la synchro instantanée
- **AES-256-GCM** pour que personne ne lise vos données (même pas nous)
- **CRDT** pour fusionner les modifs sans conflit
- **Curseurs partagés** pour voir qui fait quoi

### Il faut un serveur ?

Oui, un relais. Le projet en met un à disposition : `wss://sync.zeroneurone.com`. À coller une fois dans **Partager** → **Serveur de synchronisation**, et c'est parti. Vos invités, eux, le reçoivent avec le lien. Vous préférez le vôtre ? Il s'héberge, voir [Collaboration]({{< relref "/features/collaboration" >}}).

### C'est vraiment sécurisé ?

La clé de chiffrement est dans l'URL, après le `#`. Ce fragment n'est jamais envoyé au serveur (c'est un standard web). Le serveur voit passer des octets chiffrés, point.

### On peut discuter d'un élément sans toucher à ses notes ?

Oui, avec les **commentaires** : section dédiée dans le panneau de détail d'un élément ou d'un lien. Un badge signale sur le canvas ceux qui attendent une réponse, et on les marque comme résolus une fois l'affaire réglée. Les notes restent propres, la discussion a sa place.

### Combien de personnes max ?

Techniquement, pas de limite. Pratiquement, au-delà de 10 ça peut devenir confus. Mais ça marche.

### Je peux bosser offline pendant une session partagée ?

Oui. Vos modifs sont stockées localement. Rouvrez le dossier une fois reconnecté, il retrouve la session tout seul.

### Les fichiers joints suivent ?

Oui, jusqu'à **50 Mo** par fichier. Au-delà, il reste chez vous. Au-dessus de 10 Mo, prévoyez un café.

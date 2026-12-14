# NeuroneDB

Moteur de base de données NoSQL embarqué dans le navigateur, pour des données d'enquête : documents JSON
sans schéma, avec des index natifs sur le **graphe**, l'**espace** (carte, canevas), le **temps**, le
**texte** et les **vecteurs**. Il tourne dans un Worker, stocke ses données sur OPFS et les chiffre avec une clé fournie par
l'application.

> Statut : le moteur est écrit et testé (Node, Chromium, Firefox). Il vit dans le dépôt de ZeroNeurone,
> son premier consommateur (`packages/neuronedb`), et suit ses versions. Le format de stockage est
> versionné (format 13 ; blocs compressés puis chiffrés depuis le format 9) et migrable.

## Ce qu'il fait

- **Documents JSON** `{ id, ... }` par collections, écrits par lots (`putMany`, `writeMany` atomique sur
  plusieurs collections), lus par id ou parcourus.
- **Requêtes composées** (`query`) : et, ou, non ; égalité, listes, intervalles, `between`, présence,
  texte contenu, début, fin, expression régulière, texte approché, distance ; sur un chemin ou une
  expression de valeur (repli sur un autre champ, choix dans une liste d'objets, conversions en texte,
  nombre, instant, date civile, jour). Le planificateur sert ce qu'il peut par les index et revérifie le
  reste ; `indexOnly` refuse de tout relire.
- **Index** déclarés à l'exécution :
  - de champ, sur un chemin ou une expression, pliés ou non (sans majuscules, sans accents), par clé
    pour les listes `[{ key, value }]` ;
  - de morceaux de mots (trigrammes) et de mots, pour `contains`, `starts`, `ends`, `regex` et le texte
    approché ;
  - géographique (`near` exact, pôles et antiméridien) et de points 2D (`inBox`, `gridCount`, `extent`) ;
  - d'intervalles de temps (`inWindow`) ;
  - plein texte (`search`).
- **Graphe** : une collection peut être déclarée d'arêtes (`from`, `to`, date facultative). Voisinage
  sur plusieurs sauts, plus court chemin, atteignables depuis un ensemble, sous-graphe induit,
  correspondants d'un nœud avec le sens, arêtes de plusieurs nœuds en un appel (voisin, date, sens), histogramme dans le temps, nœuds au voisinage proche
  (`similarNodes`) ; fenêtres de temps partout.
- **Vecteurs** (`similar`, `similarText`) : les plus proches voisins de vecteurs calculés par l'hôte,
  gardés quantifiés (int8), préfiltrés par des ids ou une requête.
- **Abonnements** (`subscribe`) : une requête renvoyée à chaque changement, par lot.
- **Export en flux** (`exportCollection`), image figée, pour une sauvegarde lisible sans le moteur.
- **Lecture de fichiers Parquet** (`neuronedb/parquet`, point d'entrée à part), pour les imports massifs.

## Comment il est fait

- **Segments immuables en colonnes**, écrits une fois puis publiés par un manifeste, lus à travers un
  **cache borné de blocs déchiffrés** (64 Mio par défaut) : rien de volumineux n'est chargé à l'ouverture.
- **Delta** : petit journal chiffré en ajout seul, rejoué en mémoire à l'ouverture, fusionné à la lecture,
  vidé en segment ; compaction par niveaux.
- **Chiffrement AES-256-GCM** (WebCrypto) par blocs de 64 Kio, index et journal compris. La clé brute
  (32 octets) vient de l'hôte : le moteur ne dérive aucune clé et ne gère aucun mot de passe. Il
  fonctionne aussi sans clé.
- **Un seul onglet** ouvre une base (verrou Web Locks : un second reçoit `BUSY` tout de suite).
- **Paquet ESM léger** : rien n'est chargé à l'import, le Worker n'est créé qu'à `open()`, aucun WASM.
- **Aucune notion métier** : collections, documents, arêtes, positions, instants, textes. L'adaptation à
  une application vit dans l'application.

## Exemple

```ts
const { NeuroneDB } = await import('neuronedb');
const db = await NeuroneDB.open({ name: 'enquete-42', key }); // key : Uint8Array de 32 octets, ou rien

await db.ensureCollection('appels', { edges: { from: 'source', to: 'cible', at: 'date' } });
await db.ensureIndex('appels', 'type');
await db.putMany('appels', [{ id: 'a1', source: '+33600000001', cible: '+33600000002', date: 1709600000000, type: 'sms' }]);

const { ids } = await db.query('appels', { and: [{ path: 'type', op: 'eq', value: 'sms' }, { path: 'date', op: 'between', value: [t0, t1] }] });
const voisins = await db.neighbors('appels', '+33600000001', { depth: 2, window: [t0, t1] });
await db.close();
```

La notice complète de l'API, pour une application hôte, est dans [docs/INTEGRATION.md](docs/INTEGRATION.md).

## Développer

Node 22 ou plus. Depuis la racine du dépôt de ZeroNeurone, après `npm install` :

```bash
npx tsc -b                  # TypeScript (le moteur, ses tests, puis l'application)
npm run ndb:test            # tests sous Node (Vitest)
npm run ndb:test:browser    # paquet construit, dans Chromium et Firefox : onglets, coupures brutales, mémoire
npm run ndb:build           # paquet : packages/neuronedb/dist (index.js, Worker, types)
```

ZeroNeurone n'utilise pas le paquet construit : Vite sert les sources du moteur (`resolve.alias`) et
construit son Worker avec l'application. Les bancs (`bench/`), le générateur de jeux de données et le
module Rust gardent leurs propres dépendances, décrites dans [docs/DEV.md](docs/DEV.md) : ils ne font
pas partie de l'application.

Les données de test sont **entièrement simulées** (générateur à graine fixe : relevés d'appels, positions,
messages, avec une vérité de terrain injectée) ; aucune donnée réelle n'entre dans le dépôt.

## Arborescence

```
src/
  index.ts        API publique (thread principal) ; client/ : appels vers le Worker
  worker/         point d'entrée du Worker
  engine.ts       moteur : collections, planificateur, graphe, abonnements
  storage/        segments, index triés, points, morceaux de mots, manifeste, cache, compaction, migrations
  delta/          journal chiffré en ajout seul
  crypto/         AES-GCM par blocs, hiérarchie de clés
  indexes/        champs, expressions, trigrammes, géographie, plein texte, CSR temporel
  planner/        requêtes composées, expressions de valeur
generator/        jeux de données simulés
bench/            bancs (prototypes, Dexie, SQLite WASM) et leurs résultats
tests/            unit/ (Node), browser/ (Chromium, Firefox), fixtures/ (une base figée par format)
docs/             DESIGN.md (conception, fait foi), INTEGRATION.md (notice de l'hôte), BIGDATA.md (bancs)
```

## Documents

- [docs/DESIGN.md](docs/DESIGN.md) : décisions, requêtes de référence, architecture, phases, limites.
- [docs/INTEGRATION.md](docs/INTEGRATION.md) : comment une application ouvre, écrit, interroge, migre.
- [docs/DEV.md](docs/DEV.md) : aide-mémoire de l'API, commandes et options des bancs, jeu de données.
- [docs/BIGDATA.md](docs/BIGDATA.md) : raisonnement et détail des bancs.
- [docs/RECHERCHE-DECOUVERTE.md](docs/RECHERCHE-DECOUVERTE.md) : mode opératoire de la recherche sur la
  couche découverte (P5).

## Licence

[Apache 2.0](LICENSE). Le paquet construit embarque des bibliothèques sous licence MIT : voir [NOTICE](NOTICE).

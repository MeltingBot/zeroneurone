# NeuroneDB — détail pour le développement

Détail retiré de `CLAUDE.md` le 2026-11-09, recopié tel quel. Pour l'usage par l'hôte, [INTEGRATION.md](INTEGRATION.md) fait foi ; pour les décisions, [DESIGN.md](DESIGN.md).

## État du moteur

- **Statut** : version 0.0.0, non diffusée. **P1 terminée** : le moteur de `src/` est écrit (documents JSON, `find`, graphe, `path`, points, périodes, plein texte, journal chiffré, mémoire bornée, compaction), testé sous Node (`npm run test`) et dans les navigateurs (`npm run test:browser`). Limites assumées : `docs/DESIGN.md` §10. Prochaine étape : intégration dans ZN (P4, depuis une session sur ZN) ; la migration de format est en place (DESIGN, décision 14). Prototypes des bancs dans `bench/engines/`.
**v0 = option B** (DESIGN §4, §5) : **segments immuables en colonnes**, écrits une fois puis publiés par un manifeste, et lus à travers un **cache borné de blocs déchiffrés** (64 Mio par défaut, réglable) ; chiffrement **AES-256-GCM via WebCrypto**, par blocs de 64 Kio **compressés avant d'être scellés** (depuis le format 9, DESIGN décision 18 ; format courant : 12, INTEGRATION §10) ; un petit **delta**, journal chiffré en ajout seul (notre code), rejoué en mémoire à l'ouverture, fusionné à la lecture puis vidé en segment. NeuroneDB est défini par **son API, pas par son stockage** : le format est versionné et peut évoluer derrière l'API.

## Ce qui facilite l'intégration future dans ZN

Ces contraintes viennent de l'architecture actuelle de ZN, et il faut les respecter dès la v0.

| Besoin de ZN | Ce que NeuroneDB doit offrir |
|---|---|
| Chiffrement déjà géré par ZN (DEK 32 octets dérivée par PBKDF2 ou WebAuthn PRF, `encryptionService.ts`) | `open({ key })` accepte une **clé brute** (`Uint8Array` de 32 octets). **NeuroneDB ne dérive jamais de clé et ne gère aucun mot de passe.** Il doit aussi fonctionner sans clé, car le chiffrement est optionnel dans ZN. |
| Y.js reste la source de vérité des données éditées | NeuroneDB se comporte comme une **persistance et un moteur d'index**. Il ne sait rien des CRDT. Il offre des écritures en lot idempotentes (`putMany`, `deleteMany`) et les requêtes. ZN groupe ses écritures (une validation par vidage de Y.js) : le chiffrement du delta coûte +27 à +42 % sur des petits lots validés un par un (BIGDATA §9.4). |
| Les stores Zustand deviendront le cache d'une requête | **Requêtes réactives** : `subscribe(query, callback)`, avec des notifications groupées (par lot, pas par ligne). |
| Les vues de ZN doivent charger seulement ce qui est affiché | Requêtes `inViewport` (2D canvas), `inArea` (géo), `inWindow` (temps), avec pagination et limites. |
| Propriétés libres, sans ontologie imposée | Documents JSON sans schéma. Index sur un champ **déclaré à l'exécution** (`ensureIndex(collection, path)`). |
| Embeddings fournis par un plugin (OneNeurone) | Interface `EmbeddingProvider` **injectée par l'hôte**. Sans fournisseur, l'index vectoriel est simplement inactif. NeuroneDB n'embarque aucun modèle. |
| Export et backup ZIP de ZN | `exportCollection` en flux (stream), pour que ZN reste capable de produire un ZIP lisible sans NeuroneDB. |
| Plugins ZN et ZN dans le même onglet | Une instance par base nommée, **partagée** par ZN et ses plugins : les handles synchrones d'OPFS sont exclusifs, donc un seul client ouvre réellement la base. **Un second onglet est refusé tout de suite** (`BUSY`, verrou Web Locks) : ZN bascule alors sur son mode collaboratif. |
| Bundle de ZN | **Package ESM, `sideEffects: false`, rien n'est chargé à l'import.** Le client fait 14 Ko (5 Ko compressé) ; le Worker du moteur n'est créé qu'à `open()`. Aucun WASM. ZN fera un `import()` dynamique. |
| Stack de ZN | Mêmes versions : TypeScript ~5.9, Vite 7 (mode bibliothèque), Vitest 4, Playwright. Aucune dépendance à React. |

API publique **implémentée** (P1, `src/index.ts`) :

```ts
const db = await NeuroneDB.open({ name, key?, cacheBytes?, blockBytes?, busyTimeoutMs?, deltaMaxRows?, bulkChunkDocs?, bulkWorkers?, mergeMaxDocs?, maxSegments?, compress?, upgrade? });
await NeuroneDB.copy(name, copie);                   // copie brute d'une base fermée, quel que soit son format (avant une migration)
await NeuroneDB.recover(cassee, neuve, { key?, renameLostIds?, onProgress? });    // ce qui reste lisible d'une base en CORRUPT, dans une base neuve (RecoveryReport)
await NeuroneDB.list(); await NeuroneDB.delete(name); // bases présentes [{ name, bytes }] ; suppression d'une base fermée (irréversible)
await db.ensureCollection('liens', { edges: { from: 'source', to: 'cible', at: 'date' } }); // avant la 1re écriture
const load = await db.bulkLoad('calls', { edges: DEFAULT_EDGE_FIELDS }); // collection neuve ; documents simples sans `edges`
await load.add([{ id, from, to, at }]);             // documents JSON `{ id, ... }`, par lots
await load.commit({ onProgress });                  // un segment par lot de bulkChunkDocs (écrits par bulkWorkers auxiliaires, dont certains paquets de mergeMaxDocs au plus sont fusionnés pendant l'écriture), publiés d'un coup, puis les paquets restants compactés ; avancement { step, done, total }
await db.putMany('calls', docs);                    // une transaction du delta par appel (grouper les écritures)
await db.deleteMany('calls', ids);
await db.writeMany([{ collection: 'liens', delete: ids }, { collection: 'fiches', put: docs }]); // plusieurs collections, une transaction
await db.writeMany([{ collection: 'fiches', put: [modifie], expect: [{ id, doc: lu }] }]); // conditionnelle : CONFLICT si lu a changé
await db.get('calls', id); await db.getMany('calls', ids);
await db.flush();                                   // sinon automatique au-delà de deltaMaxRows (50 000)
await db.compact('calls');                          // un seul segment, à lancer au repos ; après un vidage, compaction par niveaux (maxSegments, 8)
await db.dropCollection('calls');                   // supprime la collection, ses index et ses fichiers (irréversible) ; false si absente
await db.ensureIndex('fiches', 'pays');             // index de champ (chemin pointé), requis par find
await db.ensureIndex('fiches', 'nom', { fold: true }); // textes sans accents ni majuscules (« Émilie » = « emilie ») ; fold: 'case' : sans les majuscules seulement
await db.ensureIndex('fiches', 'date', { fallback: ['periode.debut'], cast: ['instant'] }); // index sur une expression ; keyed: 'k' : par clé d'une liste d'objets
await db.dropIndex('fiches', 'nom');                  // retire un index de champ (pour changer son pliage) ; { kind: 'text' } : index plein texte, par son nom
await db.ensureNgramIndex('fiches', 'nom', { fold: true }); // trigrammes : query contains / starts / ends / regex / fuzzy (fold: true) par l'index
await db.ensureWordIndex('fiches', 'nom');           // mots : fuzzy par le vocabulaire (avec les trigrammes fold: true)
await db.ensureGeoIndex('fiches', 'geo', { fallback: ['zone.centre'] }); // points : near exact par l'index
await db.find('fiches', { where: { pays: 'FR' }, limit, after });   // ou { pays: { in: ['FR', 'BE'] } }, { date: { gte, lt } } ; rend { docs, next }
await db.findIds('fiches', { where: { pays: 'FR' }, limit, after }); // ids seuls, sans relire les documents (égalité ou in) ; { ids, next }
await db.count('fiches', { where: { pays: { in: ['FR', 'BE'] } } }); // nombre, sans relire les documents (égalité ou in)
await db.ensurePointIndex('elements', 'canevas', { x: 'position.x', y: 'position.y' }); // + where: { path: 'kind', equals: 'Relais' } : filtré (format 10)
await db.ensureIndex('fiches', 'pays', { onProgress });  // tous les ensure…Index (construits par les auxiliaires bulkWorkers, segment par segment, au-delà de 100 000 documents) : avancement { step: 'build', done, total } (documents relus des segments existants, ~100 ms), rien si l'index existe déjà
await db.inBox('elements', 'canevas', { minX, minY, maxX, maxY }, { limit }); // { docs, truncated }
await db.extent('elements', 'canevas');            // rectangle englobant { minX, minY, maxX, maxY } ou null, sans E/S (bornes de blocs + delta ; versions masquées comprises : majorant)
await db.ensureIntervalIndex('elements', 'chrono', { start: 'debut', end: 'fin' }); // + fallback, cast: ['instant'], each: 'evenements'
await db.inWindow('elements', 'chrono', [t0, t1], { limit, after });       // chevauchement ; { docs, next }
await db.ensureTextIndex('elements', 'texte', ['label', 'notes']);
await db.search('elements', 'texte', 'dupont marseil', { limit, after }); // tous les mots, dernier = début ; { docs, next }
await db.adjacent('calls', ids, { window });        // collection d'arêtes : paires (nœud, voisin)
await db.neighbors('calls', id, { depth, window, limit });
await db.path('calls', a, b, { maxDepth, window });  // plus court chemin (nœuds, extrémités comprises) ou null
await db.edgesAmong('calls', ids, { window });      // arêtes entre ces nœuds (sous-graphe induit), ids triés
await db.edgesBetween('calls', a, b, { limit, after }); // arêtes entre deux nœuds, par date puis id, { edges, next } (curseur)
await db.entriesOf('calls', [{ id: a, window: [t0, t1] }], { direction: 'out' }); // voisin, date et sens des arêtes, sans id, en colonnes { nbr, at, out, starts, truncated }
await db.scan('fiches', { limit, after });          // parcours complet sans index, ordre des ids ; { docs, next }
for await (const docs of db.exportCollection('fiches', { batch })) {} // export en flux (lots), cohérent (image figée), pour un ZIP
await db.collections();                             // [{ name, edges, indexes, outdated? }] : de quoi recréer les collections
const stop = await db.subscribe({ op: 'inBox', collection, name, rect }, (r) => {}, (err) => {}); // initial, puis à chaque changement (par lot)
await db.stats();                                   // cache, résident, collections, delta
await db.close();
```

Dates d'arêtes (`at`) : ms entières, toute la plage des dates de JavaScript (avant 1970 comprises). Une arête sans date (`at` absent) n'apparaît que dans une requête sans limite de temps (`UNDATED`).

Erreurs typées (`NeuroneDBError.code`) : `WRONG_KEY`, `BUSY`, `CORRUPT` (donnée lue et refusée), `FORMAT`, `CLOSED`, `INVALID` (argument, ou limite du format : 2^31 − 1 documents ou nœuds par segment), `QUOTA` (stockage du navigateur plein ; `info.committed` dit si l'opération est quand même gardée, rien d'autre ne reste sur le disque, sauf après la compaction finale d'un chargement : paquets faits publiés, le reste en lots, `compact(collection, { maxDocs })` le reprend), `INTERNAL` (erreur du moteur, pas des données). `FORMAT` porte `info: { found, current, upgradable }` : une base plus ancienne migrable s'ouvre avec `open({ upgrade: true })` (irréversible).

API complète, à tenir à jour avec le code : `docs/INTEGRATION.md` (§7 pour les lectures).

## Architecture (v0, option B)

```
neuronedb/
├── src/
│   ├── index.ts           # API publique (client, thread principal) — seul point d'entrée
│   ├── client/            # proxy RPC vers le Worker, abonnements
│   ├── worker/            # point d'entrée du Worker, routage des messages
│   ├── storage/           # segments, index triés et de points, manifeste, cache borné de blocs, migrations, copie
│   ├── delta/             # journal chiffré en ajout seul (le delta), rejoué à l'ouverture, tourné à chaque vidage
│   ├── crypto/            # AES-256-GCM par blocs (WebCrypto), hiérarchie de clés
│   ├── indexes/
│   │   ├── adjacency/     # CSR temporel symétrique, parcours multi-sauts
│   │   ├── spatial/       # index de Hilbert par blocs (géo et canvas)
│   │   ├── fulltext/      # tokenisation (FTS5 unicode61) ; l'index plein texte est un index trié mot‖id
│   │   └── vector/        # colonnes quantifiées, parcours préfiltré (P3)
│   ├── planner/           # statistiques exactes des segments et ordre d'exécution
│   └── types.ts           # types publics
├── generator/             # générateur de jeu de données simulé (relevés d'appels, GPS, messages, vérité de terrain)
├── bench/                 # bancs : Dexie, SQLite, prototypes segments (et leurs briques : colonnes, CSR v3, index inversé et temporel)
├── rust/neuronedb-crypto/  # XChaCha20-Poly1305 en Rust/WASM : module de banc, non utilisé en production
├── tests/
│   ├── unit/              # logique pure (Node)
│   └── browser/           # OPFS, Worker, chiffrement, tests de crash (Vitest browser mode + Playwright)
└── docs/                  # DESIGN.md (fait foi), BIGDATA.md (raisonnement et bancs)
```

Principes :
- **Tout le moteur tourne dans un Worker.** `FileSystemSyncAccessHandle` n'existe que là. Le thread principal ne fait qu'envoyer des requêtes et recevoir des résultats.
- **Le format des segments et le schéma du delta sont versionnés** dès la première ligne, avec des migrations explicites. Une ancienne version de NeuroneDB ne doit **jamais** écrire dans une base plus récente : elle refuse de l'ouvrir en écriture.
- **Lire par blocs, jamais tout charger** : les requêtes passent par le cache borné ; la mémoire allouée doit être bornée elle aussi (P1).
- **TypeScript d'abord** (décision du 2026-11-07). Rust/WASM seulement pour un module dont le besoin est **mesuré** (banc 2 de BIGDATA §9 : parcours de graphe sur les nœuds très connectés, HNSW, FST). Rust reste la piste prioritaire si un besoin apparaît, pour sa solidité. `rust/neuronedb-crypto` (XChaCha20) est un module de banc : le chiffre de production est AES-GCM via WebCrypto.
- **Les identifiants sont normalisés par l'appelant**, ou par une fonction utilitaire exportée, avant l'indexation (E.164, e-mail, IMEI…).

## Phases (détail dans docs/DESIGN.md)

| Phase | Contenu | Condition pour continuer |
|---|---|---|
| **P0** (faite) | Générateur de données simulées + bancs Dexie et SQLite WASM brut | Chiffres de référence obtenus |
| **Bancs de validation** (faits) | BIGDATA §9.1 à §9.6 : segments, chiffrement, delta et tests de crash, cache borné, ordre de Hilbert, taille des blocs | Décisions en tête du DESIGN |
| **P1** | Socle du moteur dans `src/` : API de base et Worker, segments et cache borné (mémoire allouée bornée), AES-GCM par blocs, manifeste, delta (journal chiffré maison) avec fusion et vidage, hiérarchie de clés, tests de crash | Q1 à Q8 identiques aux prototypes, seuils tenus chiffré avec 64 Mio de cache, mémoire mesurée |
| **P2** | Planificateur, `subscribe`, partitions et compaction, fenêtres paginées ; banc 2 (TS contre Rust) si un parcours reste lent | Seuils tenus sur 5 M d'événements avec écritures dans le delta |
| **P3** | Vecteurs, `EmbeddingProvider`, Q7 sémantique, BM25 | Seuils de Q7 |
| **P4** | Intégration dans ZN (côté ZN, dans une autre session) | Usage de ZN identique, dossier de 5 M d'événements navigable |
| P5 | Couche découverte, statistiques et motifs (BIGDATA §4.2 à §4.4) | Q9 à Q14 retrouvés |
| P6 | Réplication | Recherche |

Seuil de référence validé : **2 sauts en moins de 100 ms (p95) sur 5 M d'événements.** Le prototype retenu le tient (2,6 à 11 ms, DESIGN §8). Les autres seuils sont des propositions.

## Jeu de données (entièrement simulé)

- Volumes paramétrables (petit, moyen, 5 M d'événements), **graine fixe** pour reproduire les tirages.
- **Formats réalistes** : relevés d'appels d'opérateurs (appelant, appelé, horodatage, durée, type, cellule, IMEI) et points GPS (EXIF, historiques de localisation, bornages).
- Messages courts générés à partir de modèles de phrases par thème, pour la recherche sémantique.
- **Vérité de terrain injectée** (réseau caché, numéro-relais, changement de téléphone). Les bancs vérifient que les résultats sont justes, pas seulement qu'ils sont rapides.
- **Aucune donnée réelle**, jamais, ni dans le dépôt ni dans les tests.

## Commandes

```bash
npm run build         # paquet : dist/index.js, Worker, types (dist/types)
npm run typecheck     # tsc --noEmit
npm run test          # vitest (unitaires, Node) ; charge rust/neuronedb-crypto/neuronedb_crypto.wasm
npm run test:browser  # paquet construit, onglets, coupures courtes, mémoire du Worker (Chromium), dans Chromium et Firefox (sans intervention ; -- --memory-out <fichier> garde les mesures)
npm run build && npx tsx tests/browser/run.ts --only shared  # mode partagé entre onglets seulement (tests/browser/shared.ts)
npm run build && npx tsx tests/browser/run.ts --only bulk    # chargement en masse avec auxiliaires seulement (tests/browser/pages/bulkworkers.js) ; unitaires : tests/unit/bulk-jobs, bulk-pipeline, bulk-worker-pool ; depuis la racine de ZN : npm run ndb:test:browser -- --only bulk
npx tsx bench/shared-idsets.ts --out bench/results/<date>-shared-idsets-chromium.json  # mémoire du Worker selon le nombre d'idSet en mode partagé (Chromium, paquet construit)
# WebKit : --browsers chromium,firefox,webkit (bibliothèque système libavif16 ; lancé sans les variables du snap VS Code, profil persistant)
npx tsx tests/fixtures/make-fixture.ts  # fige une base au format courant (tests/fixtures/format-<n>/), une fois par changement de format
npm run generate      # génération des jeux de données simulés
npm run bench         # bancs de mesure, résultats dans bench/results/ (--size, --engines, --browsers, --label, --cache, --block, --cleanup)
npm run bench:summary # synthèse des résultats
npm run bench:ops     # écritures courantes : NeuroneDB contre IndexedDB (en clair, chiffré, durabilité stricte)
npm run bench:crash   # tests de crash du moteur : SIGKILL ou onglet fermé pendant écritures, vidages, compactions (--browsers, --kills, --how)
npm run dev           # page de banc interactive, port 5179
npm run build:crypto  # recompile le module Rust/WASM (XChaCha20-Poly1305, SIMD128)
npm run test:crypto   # tests natifs du module Rust
```



- `--label` s'ajoute aux noms des fichiers de résultats : sans lui, deux passages du même jour s'écrasent.
- `--cache 16,64,256` (moteurs `segments-*-paged`) : budgets du cache de blocs en clair, en Mio ; la base est importée une fois puis réutilisée. `--block 64,256` : tailles des blocs de scellement, en Kio (une base par taille). `--cleanup` supprime le profil du navigateur après chaque moteur : un profil du jeu large pèse de 0,4 à 3 Go.
- Le binaire `rust/neuronedb-crypto/neuronedb_crypto.wasm` est **versionné**, pour que les tests et les bancs tournent sans chaîne Rust. On ne le régénère (`npm run build:crypto`) qu'après une modification du crate. Il faut pour cela `rustup target add wasm32-unknown-unknown`. Les options de compilation (`+simd128`) sont dans `rust/neuronedb-crypto/.cargo/config.toml`.
- SQLite3MultipleCiphers (option D1 du delta, abandonnée, DESIGN décision 5) : retiré du dépôt avec son banc (2026-11-08) ; ses résultats restent dans `bench/results/`.

## Lien avec le monorepo

- Depuis ZeroNeurone v3, le moteur vit dans le dépôt de ZN, en `packages/neuronedb`, et suit ses versions. Ce n'est pas un paquet npm : ZN le sert par un alias Vite (`neuronedb` → `src/index.ts`, `neuronedb/parquet` → `src/parquet/index.ts`), et TypeScript le lit par ses déclarations (`tsconfig.build.json`, construit en premier par `npx tsc -b`).
- Les commandes `npm run …` ci-dessus sont celles du paquet autonome. Depuis la racine de ZN : `npm run ndb:test`, `npm run ndb:test:browser` et `npm run ndb:build`. Les bancs, le générateur et le module Rust demandent les dépendances de développement de `package.json` (ici), qui ne sont pas installées avec ZN.
- La règle d'indépendance (aucun import de ZN) est vérifiée par `tests/unit/independence.test.ts`.

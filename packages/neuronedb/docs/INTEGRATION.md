# Intégrer NeuroneDB dans une application hôte

Notice pour la session qui branchera NeuroneDB dans ZeroNeurone (ZN), et pour tout autre hôte. Elle ne
décrit que l'API publique (`src/index.ts`) et les règles d'usage ; le pourquoi est dans
[DESIGN.md](DESIGN.md), les limites assumées dans son §10. L'adaptateur côté ZN vit dans ZN : on ne
l'écrit pas ici, et NeuroneDB n'importe jamais rien de ZN.

État au 2026-11-29 : format 13 (§10), version 0.0.0 du paquet.

## 1. Rôle

- NeuroneDB est une **persistance et un moteur d'index** : documents JSON par collections, voisinage
  (graphe), points 2D, intervalles de temps, plein texte. Il tourne dans un Worker, sur OPFS.
- Dans ZN, **Y.js reste la source de vérité** des données éditées. NeuroneDB ne sait rien des CRDT :
  l'hôte lui envoie des lots d'écritures et lui pose des requêtes.
- Aucune ontologie : les noms de collections, de champs et d'index sont choisis par l'hôte.

## 2. Chargement

```ts
const { NeuroneDB } = await import('neuronedb'); // rien n'est chargé avant ; le Worker naît à open()
```

- Paquet ESM, `sideEffects: false`. Le client fait environ 28 Ko (9,2 Ko compressé par gzip ; build du 2026-11-18) ; le Worker du
  moteur est un fichier à part (`dist/assets/index-*.js`), chargé par
  `new Worker(new URL(…, import.meta.url), { type: 'module' })`, que Vite sait suivre.
- Aucun WASM, aucune dépendance au chargement.
- Navigateurs essayés (`npm run test:browser -- --browsers chromium,firefox,webkit`) : Chromium 156,
  Firefox 157 et WebKit 27.2 (le moteur de Safari, version WPE de Playwright) : toute l'API, avec clé,
  onglets, réouvertures. Safari lui-même : non essayé.
- **Navigation privée sous Safari (WebKit)** : OPFS y est indisponible (`getDirectory` échoue,
  « UnknownError »), donc NeuroneDB aussi ; `open` échoue (aujourd'hui en `INTERNAL`, faute d'un code
  dédié). L'hôte doit le prévoir (repli sur son stockage actuel, ou message à l'utilisateur).

## 3. Ouvrir une base

```ts
const db = await NeuroneDB.open({ name: 'dossier-42', key: dek }); // key : Uint8Array de 32 octets, ou absente
```

- **`name`** : `[A-Za-z0-9._-]`, 1 à 128 caractères. Une base = un répertoire OPFS `neuronedb/<name>/`.
- **`key`** : la clé brute de l'hôte (pour ZN, sa DEK de 32 octets). NeuroneDB ne dérive aucune clé et
  ne voit aucun mot de passe. La clé est copiée vers le Worker ; celle de l'hôte reste à l'hôte.
  - Avec clé : tout est chiffré sur le disque (AES-256-GCM par blocs), index et journal compris.
  - Sans clé : rien n'est chiffré ; chaque bloc porte un CRC-32 (corruption détectée, pas une
    altération volontaire).
  - Une mauvaise clé, ou une base chiffrée ouverte sans clé : `WRONG_KEY`, à l'ouverture.
- Options utiles : `cacheBytes` (64 Mio par défaut : budget du cache de blocs déchiffrés),
  `deltaMaxRows` (50 000 : lignes du journal avant un vidage automatique), `deltaMaxBytes` (16 Mio :
  texte JSON écrit dans le journal avant un vidage automatique ; borne la mémoire du delta quand les
  documents sont gros), `upgrade` (§9).
- **Une base par quoi ?** C'est à l'hôte de choisir, mais le verrou est par base (§4) : avec une seule
  base pour tous les dossiers, un second onglet ne pourrait ouvrir aucun dossier. Une base par dossier
  laisse deux dossiers dans deux onglets ; supprimer le dossier supprime alors sa base (§12).

## 4. Un seul onglet par base, ou mode partagé

- Le second onglet qui ouvre une base déjà ouverte reçoit **`BUSY` tout de suite** (verrou Web Locks).
  Pour ZN : c'est le signal de basculer sur son mode collaboratif.
- `await db.close()` libère la base ; fermer puis rouvrir dans le même onglet marche. Si l'onglet se
  ferme ou plante, le navigateur libère le verrou.
- Dans un même onglet, l'hôte et ses plugins **partagent la même instance** : ne pas ouvrir deux
  fois la même base.

### Mode partagé (`shared: true`)

Pour une base que plusieurs onglets doivent lire et écrire en même temps (DESIGN, décision 36) :

```ts
const db = await NeuroneDB.open({ name, key, shared: true }); // sharedTimeoutMs : 30 000 par défaut
db.role;                                   // 'leader' | 'follower', change à la relève
const stop = db.onLeaderChange(() => { /* recréer idSet, abonnements, chargements en cours */ });
```

- Le premier onglet tient la base (**meneur**) ; les suivants (**suiveurs**) passent par son Worker,
  même API. Tous doivent l'ouvrir en mode partagé et **avec la même clé** (sinon `WRONG_KEY`). Une base
  ouverte sans `shared` dans un autre onglet donne toujours `BUSY`, et inversement.
- Base chiffrée : un suiveur prouve qu'il détient la clé, puis ses échanges avec le meneur sont
  chiffrés (AES-256-GCM, clé de session). Un onglet sans la clé ne lit rien.
- **Relève** : si le meneur ferme ou si son onglet part, un suiveur rouvre la base et devient meneur
  (40 à 90 ms mesurés). Ce qui est propre à chaque client est **perdu** : ensembles d'ids, abonnements,
  chargements en masse en cours, images figées ; `onLeaderChange` le signale. Une lecture en cours est
  renvoyée au nouveau meneur ; une écriture en cours échoue en **`UNKNOWN_OUTCOME`** : elle est atomique,
  donc à relire, ou à rejouer (`putMany` par id peut l'être sans risque). Ne jamais la rejouer en
  silence quand l'utilisateur doit savoir.
- `idSet` : 16 par onglet, 64 pour la base (`ID_SET_PER_CLIENT`, `ID_SET_SHARED_MAX`). Un onglet ne
  peut pas citer l'`idSet` d'un autre.
- Meneur silencieux pendant `sharedTimeoutMs` alors que des requêtes attendent : elles échouent en
  `CLOSED` (« onglet meneur injoignable ») ; ouverture sans réponse dans ce délai : `CLOSED` aussi.
- Autre version de NeuroneDB dans un autre onglet (après une mise à jour) : `FORMAT`, « recharger les
  autres onglets ». Seul le meneur migre une base.
- Coût : un suiveur passe par le meneur (copie des messages entre onglets, chiffrement) ; environ
  30 % de plus sur un `getMany` de 4 000 documents, 15 à 20 % sur un `bulkLoad` (mesuré, décision 36).
- `NeuroneDB.copy` et `NeuroneDB.delete` demandent toujours la base fermée partout (`BUSY` sinon).

## 5. Modèle de données

- Documents JSON `{ id, ... }`, `id` chaîne non vide, sans caractère NUL, fourni par l'hôte.
- **Collection d'arêtes** : à déclarer avant sa première écriture.

  ```ts
  await db.ensureCollection('liens', { edges: { from: 'source', to: 'cible', at: 'date' } });
  ```

  Ses documents gardent tout leur corps et sont indexés dans le voisinage. `at` est facultatif.
- **Dates des arêtes** : millisecondes entières, sur toute la plage des dates de JavaScript (avant 1970
  comprises). Une arête **sans date** n'apparaît dans aucune fenêtre de temps finie, seulement dans une
  requête sans limite (`UNDATED`) : c'est le comportement de la timeline de ZN.
- **Index**, déclarés à l'exécution (sans effet s'ils existent déjà ; `INVALID` s'ils existent autrement) :

  | Déclaration | Sert à |
  |---|---|
  | `ensureIndex(c, 'chemin.pointé', { fold })` | `find` (égalité ou bornes) ; `fold: true` : sans accents ni majuscules ; `fold: 'case'` : sans les majuscules seulement (sert exactement une condition `fold: 'case'`, sans relire les documents) |
  | `ensureIndex(c, chemin, { fold?, fallback?, pick?, cast? })` | `query` sur la **même expression** (égalité, `in`, bornes) : par exemple `ensureIndex('fiches', 'date', { fallback: ['periode.debut'], cast: ['instant'] })` |
  | `ensureIndex(c, chemin, { fold?, pick: { take, fold? }, cast?, keyed: champ })` | index **par clé** d'une liste d'objets (`[{ key, value }]`) : chaque valeur rangée sous la clé de son objet ; sert `query` avec `pick: { field: champ, equals: K, … }` (égalité, `in` ; bornes sur les nombres) |
  | `ensureNgramIndex(c, chemin, { fold?, fallback?, pick?, cast? })` | `query` sur la même expression : `contains` (au moins 3 caractères), `starts` et `ends` (au moins 2), `regex` (sans le drapeau `i` : par les littéraux que le motif impose ; motif évalué en temps linéaire, voir `query`), `fuzzy` (index `fold: true` seulement : au moins les trigrammes que les fautes admises laissent) ; candidats revérifiés |
  | `ensureWordIndex(c, chemin, { fallback?, pick?, cast? })` | avec un index de morceaux de mots `fold: true` de la même expression, `fuzzy` par le vocabulaire (mots sans accents ni majuscules, gardés en mémoire par segment) : chaque mot de la requête comparé aux mots du vocabulaire (début, fautes admises), plus les valeurs qui contiennent la requête entière |
  | `ensureGeoIndex(c, chemin, { fallback?, pick? })` | `near` sur la même expression, exactement (sans relire les documents) : tous les points `{ lat, lng }` de chaque document (un point, une liste, les objets choisis) ; blocs que le cercle peut toucher (pôles, antiméridien), puis la distance de `near` |
  | `ensurePointIndex(c, nom, { x, y, where? })` | `inBox`, `gridCount`, `extent` (canevas, carte en coordonnées brutes) ; `where: { path, equals }` : seulement les documents dont ce champ vaut ce texte (un index par tag) |
  | `ensureIntervalIndex(c, nom, { start, end?, fallback?, cast?, each? })` | `inWindow` (chevauchement) ; `fallback` : début pris à défaut à ces chemins ; `cast` : dates converties (texte ISO, `{ $date }`) ; `each` : un intervalle par objet de la liste à ce chemin (les événements d'un élément, par exemple) |
  | `ensureTextIndex(c, nom, [chemins])` | `search` |

  Déclarer un index sur des données existantes le construit pour tout ce qui est déjà écrit.
  Un index et sa version repliée (`fold`) ne coexistent pas sur la même expression : on choisit à la
  déclaration (un index replié sert aussi les comparaisons exactes, en revérifiant les candidats). Pour
  changer le pliage : `dropIndex(c, chemin, { fallback?, pick?, cast?, keyed?, kind? })` (`kind: 'ngram'`,
  `'words'` ou `'geo'` pour un index de morceaux de mots, de mots ou géographique ; déclaration et fichiers retirés ; faux s'il n'existait pas), puis
  la déclaration à nouveau. Un index plein texte se retire par son nom (`dropIndex(c, nom, { kind: 'text' })`),
  pour le redéclarer sur d'autres champs : il est reconstruit sur toute la collection à la déclaration.

## 6. Écrire

- **Grouper les écritures** : chaque appel est une transaction du journal, forcée sur le disque. Une
  écriture par vidage de Y.js, pas une par document.
- **`writeMany`** pour tout ce qui doit être atomique, sur une ou plusieurs collections :

  ```ts
  await db.writeMany([
    { collection: 'liens', delete: ['l1', 'l2'] },
    { collection: 'elements', delete: ['e1'], put: [nouvelElement] },
  ]);
  ```

  - Tout ou rien, même après un crash.
  - Entrées dans l'ordre ; dans une entrée, suppressions avant écritures ; pour un même id, la dernière
    action l'emporte.
  - Un document invalide fait refuser tout le lot (`INVALID`) : rien n'est écrit.
  - **Écriture conditionnelle** (décision 33) : une entrée peut porter `expect: [{ id, doc }]`, les
    documents tels que l'hôte les a lus (`doc: null` : absent ; l'ordre des clés ne compte pas). Tout le
    lot n'est écrit que s'ils sont encore tels quels ; sinon `CONFLICT` (`info.ids` : ceux qui ont
    changé), rien n'est écrit : relire, refaire le calcul, réécrire. Une lecture puis une écriture de
    l'hôte ne perdent ainsi rien d'une autre écriture faite entre les deux.

    ```ts
    const [avant] = await db.getMany('elements', ['e1']);
    await db.writeMany([{ collection: 'elements', put: [modifie(avant)], expect: [{ id: 'e1', doc: avant }] }]);
    ```
- `putMany(c, docs)` et `deleteMany(c, ids)` en sont deux cas particuliers. Écrire un document
  existant le remplace en entier (pas de fusion de champs).
- **Un id en double dans un même lot** : `putMany` et `writeMany` gardent le dernier document de cet
  id, sans erreur ; `bulkLoad` refuse un id en double dans tout le chargement, dans un lot comme d'un
  lot à l'autre (`INVALID`, « Id en double dans le chargement »).
- **Mêmes motifs hors de la base** : `compileLinearRegex(motif, drapeaux)` (exporté) rend le moteur des
  `regex` de `query` (`test(texte)`), ou lève `INVALID` pour un motif refusé ; un hôte qui évalue aussi
  des motifs sur ses propres données (ZN : le graphe) répond ainsi comme la base, en temps linéaire.
- **Documents vérifiés dans l'onglet** (`putMany`, `writeMany`, `BulkLoad.add`), avant tout envoi :
  JSON seulement (null, booléen, texte, nombre fini, tableau, objet simple, 256 niveaux au plus) ; une
  Date est admise et rangée en texte ISO. `INVALID` (id et chemin dans le message) pour une fonction,
  un symbole, un bigint, `NaN` ou `Infinity`, `undefined` dans une liste, un objet d'une autre classe ;
  rien n'est écrit du lot. Une propriété `undefined` vaut une propriété absente.
- **Demi-paire de substitution isolée** (un emoji coupé par un `slice`) : remplacée par U+FFFD dans
  les documents écrits, comme dans les ids et valeurs cherchés et les déclarations d'index (décision 38). La relecture rend U+FFFD
  à sa place ; une recherche faite avec la chaîne d'origine retrouve le document. Une paire valide n'est
  pas touchée.
- **Imports massifs** (un plugin d'import, par exemple) : `bulkLoad` sur une collection **neuve ou vide**, par lots de
  `add`, puis `commit` (tout est publié d'un coup ; `abort` abandonne). Les ajouts suivants passent par
  `writeMany`. Un `commit` de plusieurs lots réunit ensuite les segments : les lectures sont servies
  pendant ce temps, pas les écritures (point suivant). `commit({ onProgress })` en donne l'avancement (`CommitProgress`, au plus
  tous les 100 ms par étape) : `write` (dernier lot écrit), `index` (ses index, n sur total), `merge`
  (documents relus pendant la fusion des lots, sur total), `mergeIndex` (index fusionnés, n sur total).
  **Index construit après coup** : sur des segments existants, `ensureIndex`, `ensureNgramIndex`, `ensureWordIndex`,
  `ensureGeoIndex`, `ensureIntervalIndex`, `ensurePointIndex`, `ensureTextIndex` et `ensureVectorIndex` relisent chaque
  document (plusieurs minutes sur 25 millions de lignes). Leur dernière option `onProgress` donne l'avancement : étape
  `build`, `done` documents relus sur `total` (documents des segments ; le delta n'est pas relu), un premier rappel à
  0, au plus tous les 100 ms, le dernier à `total`. Aucun rappel si l'index existe déjà ou si la collection n'a
  aucun segment. En mode partagé, l'avancement parvient aussi à un onglet suiveur (même canal que `commit`).
  Navigateur : les lots sont écrits par des Workers auxiliaires lancés depuis le Worker du moteur (option `bulkWorkers`, défaut
  `min(4, max(1, cœurs − 3))`, `0` : tout dans le moteur). Côté CSP, `worker-src 'self'` suffit : les Workers de compression
  sont lancés depuis les auxiliaires, pas depuis l'hôte. Sans Worker ou sans répertoire rouvrable, l'écriture se fait sur place.
  Les paquets de lots (`mergeMaxDocs`, 1 000 000 de documents par défaut) sont fusionnés pendant l'écriture : `merge` peut donc
  arriver avant la fin des `write`, et son `total` grandit à chaque paquet fermé (seul `done` est monotone).
  Les mêmes auxiliaires construisent, segment par segment, un index déclaré après coup (`ensure…Index`) sur une collection d'au
  moins 100 000 documents sans arêtes ; `build` compte alors les documents que les auxiliaires ont relus. `bulkWorkers: 0` : sur place.
- **Pendant les opérations longues** (validation d'un chargement de plusieurs lots, `compact`, déclaration d'un index sur une collection déjà remplie), les lectures envoyées avant toute écriture en attente sont servies au fil de l'opération (attente au plus de l'ordre de 2 s pour 1 M de documents) ; elles voient l'état d'avant l'opération. Une lecture envoyée après une écriture attend celle-ci, donc la fin de l'opération.
- Le vidage du journal en segment et la compaction par niveaux sont automatiques. `compact(c)` réunit
  tout en un segment : à lancer au repos, car les écritures attendent sa fin.
- `dropCollection(c)` supprime une collection entière, ses index et ses fichiers, sans relire ses
  documents (le journal est vidé d'abord) ; irréversible, rend `false` si elle n'existait pas. Les
  abonnements qui la lisent reçoivent une erreur `INVALID`.
- La place des suppressions et des réécritures revient d'elle-même : le journal est vidé dès que ses
  lignes mortes (documents réécrits ou supprimés depuis) dépassent les vivantes et 512 lignes ; un
  segment dont au moins la moitié des lignes (et 512) sont supprimées est réécrit sans elles, dans
  l'écriture qui passe le seuil. En dessous, la place reste prise jusqu'à la compaction par niveaux.
  Un segment dont toutes les lignes sont supprimées est retiré quel que soit leur nombre : une
  collection vidée ne garde aucun fichier.

### Lire un fichier Parquet (`neuronedb/parquet`)

Point d'entrée à part, chargé seulement quand l'hôte l'importe (lecteur et décompresseurs embarqués,
environ 147 Ko, 34 Ko compressé) ; `neuronedb` ne le charge jamais. Il lit le fichier, il n'écrit rien :
l'hôte donne leur forme aux documents, puis les range (`bulkLoad`).

```ts
const { parquetInfo, parquetRows } = await import('neuronedb/parquet');
const info = await parquetInfo(file);  // { columns: [{ name, type, nullable }], rows, rowGroups, codecs }
for await (const { rows, done, total } of parquetRows(file, { batchRows: 5000, signal })) {
  await load.add(rows.map(versDocument));  // l'association des colonnes reste à l'hôte
}
```

- **Source** : un `File` (Blob), lu par tranches, jamais en entier ; ou des octets ; ou
  `{ byteLength, slice }`. `parquetInfo` ne lit que le pied du fichier (au plus les 512 derniers Kio).
- **Valeurs** :
  - instants en ISO 8601 UTC, à la milliseconde ;
  - dates en `AAAA-MM-JJ` ;
  - entiers 64 bits en nombre s'ils sont exacts, sinon en chaîne ;
  - nombres non finis en `null` ;
  - binaire non annoté en texte s'il est de l'UTF-8 sans caractère de contrôle, sinon en base64 ;
  - listes et structures gardées imbriquées ;
  - géométries en GeoJSON.
- **Compressions** : aucune, Snappy, gzip, zstd. Brotli, LZ4, LZO : `INVALID`, le codec nommé
  (`info.codecs` permet de le dire avant de lire).
- `columns` : seules ces colonnes sont décodées. `break` ou `signal` arrêtent la lecture
  (`AbortError` au lot suivant).
- **Mémoire** :
  - un groupe de lignes est décodé en colonnes, et les documents sont construits lot par lot ;
  - un grand groupe qui a un index des pages est lu par tranches de 100 000 lignes ;
  - un grand groupe sans index des pages (défaut de pyarrow : jusqu'à environ 1 M de lignes par
    groupe) est décodé d'un coup : environ 0,9 Gio pour 2 M de lignes en un seul groupe (DESIGN,
    décision 20).
- **Thread** : la lecture tourne là où l'hôte l'appelle. Pour ne pas figer l'interface, un Worker de
  l'hôte est préférable (non mesuré dans un navigateur).

## 7. Lire

| Appel | Rend | Pagination, limites |
|---|---|---|
| `get(c, id)`, `getMany(c, ids)` | le document, ou `null` | — |
| `find(c, { where: { champ: cond } })` | `{ docs, next }` triés par (valeur, id) | une condition sur **un seul** champ indexé : valeur, `{ in: [...] }` (10 000 valeurs au plus) ou `{ gt, gte, lt, lte }` ; `limit` 100 par défaut, 10 000 au plus ; `next` → `after` |
| `findIds(c, { where })` | `{ ids, next }` | comme `find`, sans relire les documents ; égalité ou `in` seulement ; 1 000 par défaut, 100 000 au plus |
| `count(c, { where })` | un nombre | égalité ou `in` ; sans relire les documents, mais en parcourant les clés : coût proportionnel au nombre compté |
| `countBy(c, chemin, { limit, idSet, order, fold, cast… })` | `{ groups: [{ value, count }], distinct, total, tooMany, folded }` | nombre de documents par valeur d'un champ indexé (GROUP BY … COUNT), les plus fréquentes d'abord, les moins fréquentes avec `order: 'asc'` ; sans relire les documents, en parcourant toutes les clés de l'index ; l'index compté est celui que décrivent les options, comme pour `ensureIndex` (`fold`, `cast`…), refusé s'il n'est pas déclaré : ses groupes sont les valeurs qu'une requête par cet index tient pour égales ; un tableau compte par élément, un document sans valeur dans aucun groupe ; `limit` 100 par défaut, 10 000 au plus ; `idSet` : limité à ces documents ; index replié : valeur relue dans un document du groupe ; au-delà de 200 000 valeurs distinctes, `tooMany` sans groupe |
| `scan(c, { limit, after })` | `{ docs, next }` par id | parcours sans index ; 1 000 par défaut, 10 000 au plus |
| `inBox(c, nom, rect, { limit, idSet })` | `{ docs, truncated }` | rectangle bornes comprises ; `idSet` : seulement les ids d'un ensemble (`idSet`), filtrés pendant la recherche ; **sans ordre ni curseur** ; 1 000 par défaut, 100 000 au plus |
| `idSet(ids)` · `dropIdSet(nom)` | un nom · un booléen | garde un ensemble d'ids dans le Worker, à passer en option `idSet` à `inBox` et `gridCount` : seulement ces documents, sans renvoyer les ids à chaque appel ni relire les documents écartés (le résultat d'une requête sur une carte qui se déplace) ; ids liés à aucune collection ; 16 ensembles au plus, libérés par `dropIdSet` ou la fermeture |
| `idSetOfQuery(c, expr)` | `{ set, total }` | comme `idSet`, avec toute la réponse d'une requête (`query`) servie par les index, paginée dans le Worker sans renvoyer les ids ; reprend les positions que la requête a lues ; `INVALID` si les index ne la servent pas (DESIGN décision 50) |
| `extent(c, nom)` | `{ minX, minY, maxX, maxY }` ou `null` | rectangle englobant des points de l'index, sans E/S (bornes résidentes des blocs, plus le delta) ; `null` s'il n'y a aucun point. Les versions masquées (document déplacé ou supprimé depuis) comptent : majorant, utile pour cadrer une vue avant `gridCount` |
| `gridCount(c, nom, rect, { cols, rows }, { idSet })` | `{ counts, total }` | densité : documents du rectangle comptés par case (`counts[j * cols + i]`, `Uint32Array`), sans relire les documents ; exact ; 2^20 cases au plus. Pour une zone où `inBox` serait tronqué (son échantillon suit la courbe de Hilbert : il n'est pas représentatif de la zone) |
| `inWindow(c, nom, [t0, t1])` | `{ docs, next }` par (début, id) | chevauchement, bornes comprises ; 100 par défaut, 10 000 au plus |
| `search(c, nom, texte, { prefix, rank })` | `{ docs, next, scores?, partial? }` | tous les mots ; le dernier comme début de mot (2 lettres au moins) ; sans `rank`, par ids (un document peut revenir d'une page à l'autre quand le début de mot mène) ; `rank` : classés par pertinence (BM25 sur les mots distincts : documents courts et mots complétés rares d'abord), `scores` alignés sur `docs`, au plus 20 000 candidats notés (`partial` au-delà), `next` opaque |
| `adjacent(c, ids, { window })` | paires `[nœud, voisin]` | un voisin une fois par nœud |
| `similarNodes(c, id, { k, window })` | `[{ id, score, common }]` | nœuds au voisinage proche (voisins communs pondérés par leur rareté ; un voisin de plus de 1 000 voisins ne compte pas), `common` : nombre de voisins communs ; par exemple un nouveau numéro qui reprend les correspondants d'un ancien |
| `ensureVectorIndex(c, nom, { path, dims })` · `similar(c, nom, vecteur, { k, among, where })` · `similarText(c, nom, texte, fournisseur, opts)` | `{ ids, scores, partial? }` | vecteurs calculés par l'hôte (`EmbeddingProvider { dims, embed(textes) }`, appelé dans la page) et rangés dans un champ du document ; les `k` plus proches (cosinus, 10 par défaut), préfiltrés par des ids (`among`) et une requête (`where`, 100 000 ids au plus) ; un document sans vecteur valide n'est jamais rendu ; **le vecteur n'est gardé que sous forme quantifiée** (décision 29) : `get`, `scan` et l'export rendent sa direction à 1/127 près (k / 127, norme non gardée), la même dès l'écriture, et réimportée telle quelle elle se garde à l'identique ; un vecteur invalide reste dans le document tel quel ; aucun autre index ne peut lire le chemin d'un vecteur indexé (INVALID) ; `dropIndex` d'un index de vecteurs remet les vecteurs dans les documents par une compaction complète |
| `query(c, expr, { limit, after, indexOnly })` | `{ ids, next, unplanned? }` | requête composée : `{ and }`, `{ or }`, `{ not }`, conditions `{ path, op, value?, fold?, flags?, fallback?, pick?, cast?, exists? }` (eq, neq, in, gt, gte, lt, lte, `between` ([début, fin] : une même valeur, début inclus, fin exclue), exists, contains, starts, ends, regex (drapeaux i, m, s, u ; temps linéaire : texte × états, quel que soit le motif ; `INVALID` pour une référence arrière, une assertion avant ou arrière, un modificateur `(?i:`, un octal hérité, un motif de plus de 1 000 caractères ou de plus de 10 000 états), `fuzzy` (texte approché : mots proches, sans casse ni accents), `near` (`[lat, lng, km]` sur un point `{ lat, lng }` ou une liste de points) ; fold `'case'` ou `'all'` ; chemin `id` : l'id du document, `in` jusqu'à 1 000 000 d'ids, vérifiés sans relire les documents ; `{ path: 'id', op: 'exists' }` : tous les ids) ; expression de valeur : `fallback` (chemins essayés ensuite si le champ est absent ou nul), `pick` (dans une liste d'objets, ceux dont `field` vaut `equals`, `fold: 'case'` sans les majuscules, puis `take`), `cast` (`text`, `number`, `instant`, `civil`, `day` ; une date s'écrit `{ $date: ISO }`) ; une condition est vraie si une valeur du champ la satisfait (`neq` : aucune n'est égale) ; égalités, `in` et intervalles sur un champ indexé par l'index, textes contenus, motifs et texte approché par un index de morceaux de mots, `not` d'une réponse exacte par complément des ids, le reste en relisant les documents ; un `and` lit d'abord la condition la plus étroite (comptée dans l'index sans le lire) et revérifie ses candidats sur leurs documents plutôt que de parcourir une condition 32 fois plus large (jusqu'à 20 000 candidats) ; les pages suivantes d'une même requête reprennent ses candidats tant que la collection n'a pas changé ; une condition de texte servie par un index de morceaux de mots est vérifiée sur les valeurs gardées dans l'index, sans relire les documents, et la réponse est exacte (DESIGN décision 51) ; la dernière réponse vérifiée est gardée tant que la collection n'a pas changé : relancée telle quelle, une requête répond sans rien relire (à écarter des mesures) ; `indexOnly` : sans candidats des index, rien n'est relu et la réponse porte `unplanned` (l'hôte répond autrement) (toute la collection pour `not` ou des conditions non indexées seules : coût non mesuré à grande échelle) |
| `reach(c, ids, { depth, window })` | ids | nœuds atteints depuis plusieurs nœuds en au plus `depth` sauts, sans le sens, départs compris |
| `edgesAmong(c, ids, { window })` | ids | arêtes dont les deux extrémités sont parmi ces nœuds (boucles comprises) : le sous-graphe induit, sans relire les documents (avec `reach`, les liens d'un voisinage) |
| `edgesBetween(c, a, b, { window, limit, after })` | `{ edges: [{ id, at }], next }` | arêtes entre deux nœuds, les deux sens, par date puis id (sans date après, `at: null`), `limit` au plus (1 000 par défaut, 100 000 au plus) ; `next` (`{ at, id }`) se repasse en `after` pour la page suivante, null après la dernière : aucune arête sautée, quel que soit leur nombre à une même date ; sans relire les documents (décision 32) |
| `contacts(c, id, { window, limit })` | `{ contacts: [{ id, count, first, last, out, in }], total }` | correspondants d'un nœud : nombre d'arêtes et première et dernière date (null si aucune n'est datée), les deux sens réunis, puis `out` (partant du nœud : il en est l'origine `from`) et `in` (arrivant), chacun `{ count, first, last }` ; triés par nombre ; exact, sans relire les documents ; 1 000 par défaut, 100 000 au plus |
| `entriesOf(c, [{ id, window? }], { direction, limit })` | `{ nbr, at, out, starts, truncated }` | entrées du CSR de plusieurs nœuds, chacun dans sa fenêtre : voisin, date (null sans date) et sens (`out` 1 : l'arête part du nœud) de chaque arête, sans id ni document, en colonnes ; la requête i en `starts[i]` .. `starts[i + 1]`, par date croissante ; `direction` : 'out', 'in' ou 'both' (défaut) ; `limit` par requête (10 000 par défaut, 1 000 000 au plus, `truncated` au-delà), 100 000 requêtes et 1 000 000 d'entrées rendues par appel (INVALID au-delà) ; fenêtre lue par dichotomie (décision 35) |
| `histogram(c, id, { window, buckets, direction })` | `{ from, to, counts, undated }` | arêtes datées d'un nœud (toutes, ou `direction` `'out'` / `'in'`) comptées par tranche égale de la fenêtre (à défaut, de sa première à sa dernière date) ; `undated` : ses arêtes sans date ; exact, sans relire les documents ; 10 000 tranches au plus |
| `neighbors(c, id, { depth, window, limit })` | ids atteints | `depth` 1 par défaut |
| `path(c, a, b, { maxDepth, window })` | plus court chemin (extrémités comprises), ou `null` | `maxDepth` 4 par défaut, 64 au plus ; bien plus rapide qu'une suite d'`adjacent` (§13) |

Les intersections passent par `query` : plusieurs conditions par `{ and }`, une zone circulaire par
`near`. Seul le croisement d'un rectangle d'`inBox` (index de points) avec d'autres conditions reste à
faire chez l'hôte.

`scan` paginé n'est pas une image figée : une écriture entre deux pages peut y apparaître ou non. Pour un
export ou une sauvegarde cohérente, utiliser `exportCollection` (§12).

Une suppression ne réécrit pas toujours les fichiers : sous les seuils du §6, les anciennes versions y
restent (chiffrées avec une clé) jusqu'à une compaction. Après une purge qui doit effacer, appeler `flush()` puis `compact(collection)` ;
cela réécrit toute la collection (§13).

## 8. Suivre une requête (`subscribe`)

Pour que les stores (Zustand pour ZN) deviennent le cache d'une requête plutôt qu'une copie du dossier :

```ts
const stop = await db.subscribe<{ docs: Doc[]; truncated: boolean }>(
  { op: 'inBox', collection: 'elements', name: 'canevas', rect: vueVisible, limit: 5000 },
  (r) => store.setVisible(r.docs), // tout de suite, puis à chaque changement
  (err) => signaler(err),          // erreur de réévaluation (CORRUPT, QUOTA…)
);
// …
await stop();
```

- Requêtes suivies : `get`, `getMany`, `find`, `scan`, `inBox`, `inWindow`, `search`, `neighbors`, `path`
  (mêmes paramètres que l'appel direct, avec `op` et `collection`).
- **Groupé par lot** : le Worker réévalue quand il n'a plus de requête en attente ; plusieurs écritures
  rapprochées donnent une notification. Pas de notification si le résultat n'a pas changé.
- Seuls les abonnements qu'un lot peut toucher sont rejoués (un document qui quitte ou rejoint le
  résultat) ; `neighbors` et `path` le sont à chaque écriture dans leur collection. Une vue touchée est
  rejouée en entier. Mesure sous Node seulement (DESIGN, État de la P1) ; dans un navigateur : non mesuré.
- Changer de vue (défilement, zoom) : se désabonner et s'abonner à la nouvelle requête.
- Une exception levée dans le rappel de l'hôte ne casse pas le canal ; elle est relancée hors du
  traitement (elle apparaît dans la console de l'hôte).

## 9. Erreurs

Toutes les erreurs sont des `NeuroneDBError` avec un `code` stable ; aucune promesse n'est laissée sans
rejet typé.

| Code | Sens | Que faire côté hôte |
|---|---|---|
| `INVALID` | argument invalide, ou limite du format (2^31 − 1 documents par segment) | bug de l'appelant : corriger l'appel |
| `CLOSED` | base fermée, chargement déjà terminé ; mode partagé : onglet meneur injoignable, ou état perdu à la relève | rouvrir ; recommencer |
| `BUSY` | base ouverte dans un autre onglet (sans mode partagé de part ou d'autre) | mode collaboratif (ZN), ou mode partagé (§4) |
| `UNKNOWN_OUTCOME` | mode partagé : le meneur a changé pendant une écriture | relire, ou rejouer (écriture atomique) |
| `WRONG_KEY` | clé refusée, ou base chiffrée sans clé | redemander la clé |
| `FORMAT` | format d'une autre version ; `info: { found, current, upgradable }` | §10 |
| `QUOTA` | stockage du navigateur plein ; `info.committed` | §11 |
| `CONFLICT` | écriture conditionnelle (`writeMany`, `expect`) : un document attendu a changé ; `info.ids` ; rien d'écrit | relire, refaire le calcul, réécrire |
| `CORRUPT` | une donnée **lue sur le disque** a été vérifiée et refusée | données abîmées : proposer une sauvegarde ou une restauration |
| `INTERNAL` | erreur du moteur lui-même (bug) ; les données ne sont pas en cause | **ne pas conclure à une corruption** ; garder le message pour le diagnostic |

Le message de chaque erreur garde le détail (fichier, valeur refusée) : à journaliser tel quel.

## 10. Versions et migration

- Une version plus ancienne de NeuroneDB **n'ouvre jamais** une base plus récente
  (`FORMAT`, `upgradable: false`).
- Une base d'un format plus ancien est **refusée tant que l'hôte n'a pas donné son accord** :

  ```ts
  try {
    db = await NeuroneDB.open({ name, key });
  } catch (e) {
    if (e.code === 'FORMAT' && e.info?.upgradable) {
      // demander à l'utilisateur ; garder une copie d'abord
      await NeuroneDB.copy(name, `${name}-avant-migration`);
      db = await NeuroneDB.open({ name, key, upgrade: true });
    } else throw e;
  }
  ```

- La migration est **irréversible** : après elle, une version plus ancienne de ZN ne peut plus ouvrir
  la base. Si le retour arrière compte, diffuser en deux temps : la version N sait migrer sans
  l'imposer, la version N + 1 migre.
- `NeuroneDB.copy(nom, copie)` : copie brute d'une base **fermée**, quel que soit son format ; la copie
  s'ouvre avec la même clé. Elle prend autant de place que la base (espace vérifié avant, sinon
  `QUOTA`) ; une copie qui échoue ne laisse rien.
- Format courant : **13** (index inverse des arêtes, DESIGN décision 34). Le format **9**
  (blocs compressés avant d'être scellés, décision 18) est le premier gardé : une base des formats 9 à 12
  se migre par le mécanisme ci-dessus (étapes 9 → 10 → 11 → 12 → 13, sans rien réécrire). Le moteur écrit ensuite, à l'ouverture, l'index inverse de chaque segment d'arêtes qui ne l'a pas (0,8 s pour 5 M d'arêtes, une fois). Une base d'un
  format antérieur à 9 (jamais diffusé) est refusée par `FORMAT` avec `upgradable: false` ; l'hôte la
  supprime (`NeuroneDB.delete`) et réimporte.
- **Index de morceaux de mots sans colonne des valeurs** (écrits avant la décision 51) : ils servent
  toujours, plus lentement (candidats revérifiés sur les documents). `collections()` les signale par
  `outdated` (numéros de segments) ; `ensureNgramIndex` avec la même définition refait ces seuls
  segments (42 s pour 5 M de lignes). ZN le fait avant la requête, comme pour un index manquant.
- **Compression** : chaque bloc de 64 Kio est compressé (deflate, `CompressionStream`) puis chiffré ;
  mesuré sur un référentiel réel, la base passe de 4,6 à 0,8 fois la taille du CSV. L'écriture coûte
  environ 45 % de plus, une lecture à froid un peu plus (décompression de chaque bloc lu).
  `open({ compress: false })` garde les blocs bruts (bancs). Le budget du cache (`cacheBytes`) compte
  des octets décompressés.

## 11. Stockage

- **Stockage persistant** : sans `navigator.storage.persist()`, le navigateur peut effacer toute
  l'origine, OPFS compris, quand le disque manque de place. C'est à l'hôte de le demander ; NeuroneDB ne
  le fait pas. ZN le propose déjà dans sa fenêtre de stockage, et cela couvre aussi NeuroneDB (même
  origine).
- **`QUOTA`** : stockage plein pendant une écriture, un vidage, une compaction, une déclaration d'index
  ou un chargement.
  - `info.committed === false` : l'opération n'a pas eu lieu ; la refaire après avoir libéré de la place.
  - `info.committed === true` : l'opération est gardée ; seule l'étape suivante (vidage ou compaction)
    a échoué, elle se refera d'elle-même.
  - Dans les deux cas, la base reste utilisable. Un chargement de plusieurs lots qui manque de place pendant la compaction finale
    (`committed: true`) publie les paquets déjà fusionnés et laisse le reste en lots : `compact(collection, { maxDocs })` le reprend
    (DESIGN.md, décision 44). Hors de ce cas, rien d'autre ne reste sur le disque.
- **Les écritures attendent la fin d'une compaction complète** (`compact`, `commit` d'un chargement en
  plusieurs lots) ; les lectures envoyées avant elles sont servies à ses points de pause (décision 23). La compaction automatique ne réécrit que
  les petits segments, et ceux dont la moitié des lignes est supprimée (une grosse suppression dans un
  gros segment le réécrit donc pendant l'écriture qui la valide). C'est vrai aussi à l'**ouverture** : une base
  laissée par une version d'avant avec un gros segment à moitié supprimé est réécrite dans `open()`,
  qui peut alors durer plusieurs secondes (durée non mesurée). Une compaction complète de 5 M d'appels a pris 14 s (mesure d'avant le
  durcissement, à refaire au prochain jalon des bancs).
- `stats()` rend l'état du cache, la mémoire résidente (`residentBytes` : estimation hors cache, à
  environ 10 % de la mesure sous Node, décision 28), les collections et la taille du journal.

## 12. Export et sauvegarde

- **Export lisible sans NeuroneDB** (ZIP de ZN) :

  ```ts
  for (const c of await db.collections()) {         // { name, edges, indexes, outdated? } : de quoi tout recréer
    for await (const docs of db.exportCollection(c.name, { batch: 1000 })) zip.append(c.name, docs);
  }
  ```

  **Cohérent** : l'export lit une image figée de la collection, prise au premier lot ; l'hôte peut
  écrire pendant ce temps, rien n'y apparaît. L'image est libérée à la fin de la boucle, ou à un
  `break` ; elle garde les segments remplacés entre-temps (place sur le disque) jusque-là. `scan`, lui,
  lit la collection telle quelle à chaque page.
- **Réimport** : `ensureCollection` et les `ensure*Index` d'après `collections()`, puis `bulkLoad` (ou
  `writeMany`) des documents exportés.
- **Copie brute** : `NeuroneDB.copy` (§10), pour garder une base telle quelle, chiffrée comprise.
- **Récupération (recovery)** : `await NeuroneDB.recover(cassée, neuve, { key? })` recopie ce qui
  reste lisible d'une base en `CORRUPT` dans une base neuve, sous la même clé, sans jamais écrire dans
  la base cassée (les deux fermées partout, sinon `BUSY` ; la neuve ne doit pas exister, sinon
  `INVALID`). Un lot de documents refusé est coupé en deux jusqu'au document, qui seul est perdu ; un
  segment dont un fichier indispensable est refusé est sauté ; le journal est rejoué jusqu'à sa
  première trame invalide ; les index sont redéclarés et reconstruits. Le compte rendu
  (`RecoveryReport`) donne, par collection, les documents recopiés, les perdus (un majorant), les
  segments sautés et les masques perdus (des versions remplacées ou supprimées ont pu revenir ; la
  plus récente est gardée), et l'état du journal (`intact`, `cut`, `lost`, `none`). Manifeste
  illisible (les deux emplacements) : `CORRUPT`, rien d'écrit. Garder d'abord une copie brute
  (`NeuroneDB.copy`) de la base cassée si elle doit rester telle quelle. Les ids d'un segment ne sont
  rangés qu'à part (`docBytes`), triés et courts : un de leurs blocs abîmé fait perdre tous les
  documents dont il porte l'id, même si leurs corps se lisent. Avec `{ renameLostIds: true }`, ces
  documents sont gardés : sous leur id quand les bornes du segment le donnent (un sur 64), sinon sous
  un id neuf, `RecoveryReport.renamedPrefix` suivi du segment et de la position, et comptés dans
  `RecoveryCollection.renamed`. Ce qui les désignait par leur ancien id ne s'y rattache plus, et une
  version remplacée ou supprimée depuis peut revenir (sans l'id, les masques ne se comparent pas).
  `{ onProgress }` : documents traités (recopiés, écartés ou perdus) sur ceux à lire, étape `recover`,
  au plus tous les 100 ms ; une récupération dure à peu près un chargement en masse (6 min pour 5 M
  d'éléments sous Node), de quoi le montrer à l'utilisateur.

- **Lister les bases** : `await NeuroneDB.list()` rend `[{ name, bytes }]` (les répertoires qui ont un
  manifeste ; `bytes` est null si la taille n'est pas lisible).
- **Supprimer une base** : `await NeuroneDB.delete(nom)` (irréversible ; base fermée partout, sinon
  `BUSY` ; `false` si elle n'existait pas). Le manifeste part en premier : une suppression interrompue
  ne laisse jamais une base qui semblerait valide, et la tentative suivante reprend les restes.
- **Effacement physique** : supprimer des fichiers dans OPFS ne les efface pas du disque, et les
  réécrire ne le garantirait pas non plus (SSD, stockage interne du navigateur). Pour des données
  d'enquête, seule une base chiffrée (`key`) rend illisible ce qui resterait sur le disque.

**Ce qui manque encore** (DESIGN §10) :
- `inBox` : curseur et ordre, requête par polygone (`inArea`), distance géodésique (le rectangle est en
  coordonnées brutes ; la distance géodésique existe par `near` dans `query`) : P2, si un besoin apparaît.
- `find` ne prend qu'une condition : plusieurs conditions passent par `query` (§7).

## 13. Performances : ce qui est mesuré

Chiffres de [DESIGN.md](DESIGN.md) (§7, §8, État de la P1), avec leurs fichiers dans `bench/results/` :

- Jeu large (5 M d'appels), avec clé : 2 sauts sur l'année (Q2) en 10 et 16 ms (Chromium, Firefox),
  pour un seuil de référence de 100 ms ; plus court chemin (Q3) par **`db.path`** au pire en 2,7 et 4 ms.
  **Appeler `path`**, pas une suite d'`adjacent` saut par saut : par cette voie, Q3 monte à 480 à 900 ms
  sous Firefox.
- Compaction complète de 5 M d'appels : 14 s, pendant lesquelles les écritures attendent (les lectures sont servies au fil de la fusion).
- Écritures courantes : 3 à 7 fois plus rapides qu'IndexedDB chiffré à partir de 10 documents par lot ;
  réouverture plus lente (le journal est rejoué : 97 et 201 ms pour 16 200 documents).
- Mémoire du Worker (Chromium) : environ 4,5 Mio plus le cache alloué ; borne vérifiée pour un cache de
  16 Mio.

**Ces chiffres datent d'avant le durcissement** (CRC-32 en clair, vérifications des valeurs lues,
dates en 64 bits) : le prochain jalon des bancs les remesure. Non mesurés : le coût de `subscribe`
dans un navigateur, Safari.

## 14. Liste de contrôle de la session ZN

1. Chargement par `import()` dynamique, derrière l'interface de stockage de ZN ; Dexie reste disponible
   pendant la transition.
2. Choix d'une base par dossier (ou autre), et ce que cela implique pour `BUSY` ; suppression d'un
   dossier par `NeuroneDB.delete` (§3, §12).
3. DEK de ZN passée à `open({ key })` ; sans chiffrement dans ZN, pas de clé.
4. `BUSY` → mode collaboratif.
5. Écritures groupées par vidage de Y.js, en `writeMany` quand elles doivent être atomiques
   (un élément et ses liens).
6. Vues pilotées par requête : `subscribe` sur la zone visible (canevas, carte), sur la fenêtre de la
   timeline, sur la recherche.
7. Erreurs : `CORRUPT` et `INTERNAL` distinguées dans l'interface ; `QUOTA` et `info.committed` gérés ;
   messages journalisés.
8. Migration : `FORMAT` + `upgradable` → accord de l'utilisateur, `NeuroneDB.copy`, puis `upgrade: true`.
9. Export ZIP par `collections()` et `exportCollection` ; réimport par `bulkLoad`.
10. Stockage persistant demandé (déjà proposé par ZN).
11. Créer une enquête depuis la page d'accueil et depuis la page des dossiers ; un petit dossier doit
    marcher à l'identique (critère P4).

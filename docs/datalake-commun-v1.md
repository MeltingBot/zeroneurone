# Référentiel : un DataLake commun à plusieurs dossiers (v1)

Note de conception pour une implémentation à venir. Elle ne décrit pas du code existant.

Les décisions D1 à D8 ont été tranchées avec l'utilisateur le 2026-12-05 (§8).

Date : 2026-11-29. État du code de référence :
- ZN : branche `fix/datalake-pertes`, commit `8b25f691` ;
- NeuroneDB : dépôt `neuronedb`, commit `15d82d2`.

## 1. Besoin

Aujourd'hui, chaque dossier a sa base NeuroneDB (`zn-<dossierId>`). Son DataLake vit dans les collections `imported*` de cette base, et rien ne se partage entre dossiers.

Le besoin : un **référentiel**, c'est-à-dire un DataLake importé une fois (abonnés, antennes, registre de sociétés…) et utilisé par plusieurs dossiers.

Décisions prises avec l'utilisateur :

| Sujet | Décision |
|---|---|
| Usage | Un référentiel, en plus du DataLake propre à chaque dossier, qui reste. Les dossiers l'interrogent et en copient des éléments dans leur graphe. |
| Corrections à la main | Elles valent pour tous les dossiers : une seule version de chaque ligne. |
| Plusieurs onglets | Mode partagé « meneur » dans NeuroneDB : le premier onglet tient la base, les autres passent par lui, et un autre prend la relève s'il part. |
| Copies déjà faites dans d'autres dossiers | Elles sont signalées à l'ouverture du dossier. L'utilisateur choisit de les réaligner. Rien ne change sans lui. |

Hors périmètre v1 :
- recouper les DataLakes de plusieurs dossiers ;
- un lac unique pour tous les dossiers ;
- partager le référentiel avec les collaborateurs Y.js : il reste local, comme le DataLake (`tabStore.ts:26-28`) ;
- écriture dans un référentiel par les plugins (`api.datalake`).

## 2. Contraintes relevées

| Contrainte | Source | Conséquence |
|---|---|---|
| Un verrou Web Locks par base. Un second onglet reçoit `BUSY` tout de suite. | NeuroneDB `src/client/index.ts:162-190` ; DESIGN décision 11 | Sans changement du moteur, deux onglets ne peuvent pas lire le même référentiel en même temps. Le mode meneur est la solution (§4). |
| Le mode partagé a été écarté le 2026-11-11, parce qu'il « n'apporte rien tant que ZN refuse le même dossier deux fois ». | DESIGN.md:437 | Le référentiel est le cas qui lève cette objection. La ligne de DESIGN est à rouvrir. |
| Aucune requête ne traverse deux bases. | API NeuroneDB | Une requête vise soit le DataLake du dossier, soit un référentiel, jamais les deux ensemble. |
| `sweepOrphans` et `clear()` suppriment toute base `zn-*` qui ne correspond à aucun dossier. | `src/db/neuronedbPool.ts:341-373` | **Une base de référentiel nommée `zn-…` serait effacée au démarrage.** Il faut un préfixe distinct. |
| Les `idSet` sont gardés par handle (WeakMap). Le moteur en garde 16 au plus par base (`ID_SET_MAX`). | `src/services/dataLakeIdSet.ts:18` ; NeuroneDB `src/engine.ts:619,3642` | Ils sont perdus à chaque fermeture de la base ou à chaque relève. En mode partagé, le plafond se partage entre les onglets. |
| Une seule DEK globale pour toutes les bases. | `src/db/storageSelect.ts:35-52` | Le référentiel est chiffré comme les dossiers. `reencryptStorage` doit le parcourir. |
| Les services DataLake prennent un handle de base, sans `dossierId`. | `massView`, `massQuery`, `query/ndb/*`, `dataLakeGroupBy`, `dataLakeEdit`, `massImport`, dispositions | Ils s'appliquent tels quels à la base d'un référentiel. C'est le principal levier de réutilisation. |
| La copie d'une ligne dans le graphe garde l'id de la ligne dans la propriété `DataLake` (`IMPORTED_ID_PROPERTY`). | `src/db/importedData.ts:94` ; `importedPromotion.ts:577,588,730` | Les ids `<table>#<id>` ne sont uniques que dans une base. Il faut savoir de quelle base vient une copie. |
| `copyUpdate` reporte une correction sur les copies du dossier ouvert seulement. | `src/services/dataLakeEdit.ts:276` ; `dataLakeEditHistory.ts:49,94` | Les copies des autres dossiers ne suivent pas. D'où la détection à l'ouverture (§7). |

## 3. Modèle

### 3.1 Base d'un référentiel

- **Nom** : `znref-<uuid>`, et `znref-<uuid>-b` pour le changement de clé, comme `baseNames` (`neuronedbPool.ts:77-91`).
  - Il est hors du préfixe `zn-`, donc `sweepOrphans` et `clear()` ne le voient pas.
  - Le test de non-régression est au §11.
- **Collections** : les mêmes que le DataLake d'un dossier, `importedElements`, `importedLinks`, `importedMeta`, `importedLayout`, `importedIslands`, `znMeta`, avec les mêmes index (`dataLakeWrite.ts`, `massImport.ts`).
  - Pas de collections du graphe de travail (`elements`, `links`…) dans cette base.
- **Champ ajouté aux lignes d'un référentiel** : `rev` (nombre, en ms).
  - C'est l'instant de la dernière écriture de la ligne : import, ré-import, correction ou annulation.
  - Il sert à la détection du §7. Pas d'index : on lit les lignes par id.
  - Le DataLake d'un dossier peut l'avoir aussi, sans s'en servir.
- **Repère de jour** : `tDay: true` sur un élément, `atDay: true` sur un lien (les lignes que lisent et écrivent les plugins le portent aussi). Il dit que la date de la ligne (`t`, `at`) est un jour calendaire donné par son minuit UTC (une date écrite sans heure), non un instant. Sans repère, la date est un instant, enregistré tel que la source le donne, même à minuit UTC pile ; la valeur ne sert jamais à reconnaître un jour. Les lignes écrites avant ce repère n'en ont pas et se lisent comme des instants ; un nouvel import le pose. Dans l'export Parquet, la colonne booléenne `date_only` le porte.
- **Trace de correction** : `edited.<champ>` passe de `{before, absent?, at}` à `{before, absent?, at, dossierId?}`.
  - `dossierId` dit depuis quel dossier la correction a été faite. Il est absent pour une correction faite hors dossier.
  - `corrected()` et `keepCorrections()` (`dataLakeEdit.ts:115,145`) le reportent sans rien changer d'autre. `restoredField()` (annulation) rend aussi le dossier de la correction d'avant.
- Étape 4 : `rev` (`REV_FIELD`) est écrit partout, référentiels et DataLake d'un dossier, par toute écriture de ligne : import et ré-import (`writeMass`, ligne par lot), correction, annulation, rétablissement, datation, lignes des plugins (`dataLakeWrite`). Le `dossierId` des traces est celui du dossier ouvert ; une correction faite depuis l'onglet B d'un référentiel tenu par l'onglet A passe par A et porte B.
- **Document `importedMeta` `referential`** : `{ id: 'referential', referentialId, name, format: 1 }` (`REFERENTIAL_DOC`). L'id du document est fixe, celui du référentiel est dans `referentialId`. Il rend une base de référentiel reconnaissable sans le registre (export, réparation).

- **Document `importedMeta` `stats`** : les statistiques de la page du référentiel (`STATS_DOC`, `src/db/lakeStatsDoc.ts`), dans la base elle-même donc chiffrées avec elle : les noms de tags et de propriétés sont des données, ils ne vont pas dans le registre Dexie.
  - Contenu : date (`at`), nombre de lignes, tags (les 100 plus gros, le reste compté), lignes sans tag, et par propriété les lignes renseignées et les valeurs distinctes (au plus 10 000 suivies, puis `capped`), propriétés lues par la recherche.
  - Comptées sur tout le DataLake pendant l'import en masse dans un DataLake vide (`StatsAccumulator`, ligne par ligne), sinon par un parcours paginé de tout le DataLake (`scanStats`), aussi pour l'import d'archive, la fusion et le recalcul à la demande.
  - Toute écriture dans `importedElements` par un handle prêté (`withReferential`, `staleOnWrite`) marque le document périmé (`stale`, `staleRev` incrémenté) avant d'écrire ; un import arrêté ou en échec le laisse donc périmé. Un recalcul qui voit `staleRev` bouger pendant son parcours enregistre ses chiffres comme périmés. La récupération d'une base endommagée le marque aussi.
  - Absent (DataLake d'avant) : la page le calcule une fois à l'ouverture.

### 3.2 Registre (base Dexie `zeroneurone-storage`, `src/db/storageDatabase.ts`)

Version 2 du schéma : `storageBases` et `pendingRows` restent inchangés, et deux tables s'ajoutent.

```
referentials:        'id'                                  // { id, name, base, encrypted?, elements?, links?, createdAt }
dossierReferentials: '[dossierId+referentialId], dossierId, referentialId'
                                                           // { dossierId, referentialId, attachedAt }
referentialCopies:   '[dossierId+referentialId+rowId], [dossierId+referentialId]'
                                                           // { dossierId, referentialId, rowId, alignedAt }
```

- `referentials.encrypted` joue le même rôle que `storageBases.encrypted` : il dit si la base est chiffrée, et il permet de reprendre un changement de clé interrompu.
- `referentials.elements` et `referentials.links` sont les comptes gardés à la fermeture, pour l'accueil.
- `referentialCopies.alignedAt` dit sur quelle écriture de la ligne la copie est alignée : le `rev` de la ligne lue (ou l'instant d'avant la lecture, pour une ligne sans `rev`), au réalignement, à « Ignorer », et quand la vérification du §7 ne trouve pas d'écart. À la copie, il vaut 0 : la copie est vérifiée une fois à l'ouverture suivante.
- **Ce qui fait foi : le graphe.** Une copie, ce sont les propriétés `DataLake` et `DataLakeRef` d'un élément du graphe. `referentialCopies` n'est qu'un cache de `alignedAt`.
  - Des copies arrivent sans entrée : import ZIP, Y.js, annulation d'une suppression. Des entrées restent sans copie : élément supprimé, annulation de la copie.
  - À chaque ouverture du dossier, avant le §7, la table est donc réconciliée avec le graphe :
    - une copie sans entrée en reçoit une, avec `alignedAt = 0`. Elle est vérifiée une fois et ne sera signalée que si elle diffère ;
    - une entrée sans copie est supprimée.
    - un rattachement `dossierReferentials` sans aucune copie est supprimé (D2), et une copie dont le dossier n'est pas rattaché lui crée son rattachement.
  - Un collaborateur qui reçoit la copie par Y.js et qui a le même référentiel (même `referentialId`) est donc couvert lui aussi.
- Rien dans le Y.Doc, rien dans la base `zeroneurone`.

### 3.3 Copie dans le graphe

Une copie venue d'un référentiel porte deux propriétés :
- `DataLake` = l'id de la ligne, comme aujourd'hui ;
- `DataLakeRef` = l'id du référentiel (nouvelle constante `REFERENTIAL_ID_PROPERTY` dans `importedData.ts`).

Pourquoi une seconde propriété plutôt qu'un id qualifié (`ref:<id>/<ligne>`) : la valeur de `DataLake` garde son sens partout où elle est lue (`importedPromotion.ts:463`, `query/ndb/imported.ts`). Ces lectures doivent seulement ajouter une condition :
- côté DataLake du dossier, une copie **sans** `DataLakeRef` ;
- côté référentiel R, une copie **avec** `DataLakeRef = R`.

Cela vaut pour :
- la mise en évidence des éléments déjà copiés (`MassLayer.tsx:177-186`, qui passe par `importedIdOf`, `importedPromotion.ts:463`) ;
- la réutilisation d'une copie existante (`importedPromotion.ts:11-13`) ;
- `copyUpdate` (`dataLakeEditHistory.ts`) ;
- les requêtes qui joignent graphe et DataLake (`query/ndb/imported.ts`).

À `toProperties` (`importedPromotion.ts:432`), ignorer `REFERENTIAL_ID_PROPERTY` comme `IMPORTED_ID_PROPERTY`.

## 4. NeuroneDB : mode partagé « meneur »

Ce changement est dans le moteur, et il est opt-in.

### 4.1 API

```ts
NeuroneDB.open({ name, key, shared: true, ... })
db.role            // 'leader' | 'follower' (lecture seule, change à la relève)
db.onLeaderChange(cb: () => void): () => void
```

- Sans `shared`, le comportement reste celui d'aujourd'hui (`BUSY`). Les bases de dossier ne changent pas.
- Avec `shared`, `open` ne rend plus `BUSY` à cause d'un autre onglet.
- `onLeaderChange` prévient l'hôte que l'état propre au client a été perdu : `idSet`, abonnements, chargements en cours et images figées.

### 4.2 Élection

- Le verrou existant `neuronedb:<nom>` désigne le meneur. Le premier onglet l'obtient (`ifAvailable`), lance le Worker et ouvre la base : c'est le chemin d'aujourd'hui.
- Si le verrou est pris, l'onglet devient **suiveur**. Il ne lance pas de Worker de base. Il demande le même verrou **sans** `ifAvailable`, en tâche de fond.
  - Quand le navigateur le lui accorde (meneur fermé ou planté), il devient meneur (§4.5).
- Le suiveur tient aussi un verrou à lui, `neuronedb:<nom>:client:<clientId>`, jusqu'à `close()`. `clientId` est un UUID par ouverture.

### 4.3 Transport

- Le **Worker du meneur** ouvre un `BroadcastChannel('neuronedb:<nom>')`. Un Worker dédié le peut, donc rien ne passe par la page du meneur.
- Un suiveur reçoit les réponses sur son propre canal `neuronedb:<nom>:<clientId>`. Ainsi les réponses ne sont pas diffusées à tous.
- Messages, dans l'ordre d'une ouverture :
  - `hello {clientId, protocol, format}` : réponse `challenge {nonce}`, ou `denied {reason: 'version'}` si `protocol` ou `format` diffère de celui du meneur ;
  - `proof {clientId, mac}` : réponse `welcome` ou `denied {reason: 'key'}` (§4.6) ;
  - sans réponse à `hello`, par exemple pendant une relève, le suiveur le renvoie toutes les 250 ms jusqu'au délai d'ouverture (`sharedTimeoutMs`) ;
  - `{clientId, id, req}` : réponse `{id, ok, result | error}` ;
  - `progress` et `live`, comme le protocole actuel (`client/index.ts:60-94`), étiquetés par `clientId` ;
  - `bye {clientId}`.
- La classe `Rpc` (`client/index.ts:101-114`) prend un transport abstrait `{ postMessage, onmessage }` au lieu d'un `Worker`. Le meneur garde le `Worker`, le suiveur utilise le canal.
- Les `transfer` sont ignorés côté suiveur : `BroadcastChannel` clone, il ne transfère pas.
- Présence du meneur (D8, choix confirmé le 2026-12-05) : pas de délai par requête, qui ferait échouer à tort une opération longue mais saine. Le suiveur envoie un signal toutes les 5 s au plus ; si le meneur ne répond plus depuis `sharedTimeoutMs` (30 s par défaut) alors que des requêtes attendent, elles échouent en `CLOSED` avec un message qui nomme le meneur injoignable. Mesuré dans NeuroneDB (décision 36) : pendant une validation de 3 à 10 s, le meneur répond en moins de 0,3 s.

### 4.4 État par client dans le Worker

Ce qui est propre à un client est rangé par `clientId`. Le meneur lui-même est un client.
- les chargeurs `bulkLoad` (`bulkLoad.begin`) ;
- les abonnements (`subscribe` / `unsubscribe`) ;
- les images figées (`snapshot.open` / `snapshot.release`) ;
- les `idSet`.

Pour les `idSet`, le plafond de 16 par base devient un plafond par client. Le total est borné à 64 pour la base (D6). Ces deux valeurs sont confirmées ou révisées par une mesure mémoire à l'étape 0.

Quand un client disparaît, son état est libéré :
- `bye` explicite ;
- sinon, le meneur demande le verrou `neuronedb:<nom>:client:<clientId>`, qui lui est accordé quand l'onglet du client est fermé ou planté.

La file du Worker reste séquentielle : les écritures de plusieurs onglets passent l'une après l'autre. Il n'y a pas de nouvelle concurrence dans le moteur. Les points de pause (décision 23) restent valables.

### 4.5 Relève

1. Le suiveur obtient le verrou principal, lance son Worker et ouvre la base (37 à 73 ms mesurés après la fermeture brutale d'un onglet, DESIGN.md:309).
2. Il diffuse `leader {clientId}` sur le canal.
3. Côté client, pour toute requête en cours au moment de la relève :
   - une **lecture** (ensemble `READS`, `worker/index.ts:213`) est renvoyée au nouveau meneur ;
   - une **écriture** est rejetée avec le nouveau code `UNKNOWN_OUTCOME`. `writeMany` est atomique (tout ou rien), donc la base est cohérente. À l'hôte de relire ou de rejouer : `putMany` par id peut être rejoué sans risque ;
   - un `bulkLoad` en cours est perdu, en `CLOSED`, et l'hôte le recommence.
4. `onLeaderChange` est appelé dans chaque client.

### 4.6 Clé

Un suiveur ne doit pas lire une base chiffrée sans détenir la clé : un onglet dont la session ZN n'est pas déverrouillée ne doit rien lire.

**Menace visée** : un autre contexte de la même origine (onglet de ZN non déverrouillé, plugin, extension qui injecte du script) qui écoute ou parle sur les canaux. `BroadcastChannel` n'a aucune protection : tout contexte de la même origine peut écouter un canal et y écrire. Un défi à l'ouverture seul ne suffit donc pas, puisqu'il laisserait passer en clair les requêtes et les réponses qui suivent.

Protocole :
1. Le meneur envoie un `nonce` aléatoire de 32 octets (`challenge`).
2. Les deux côtés dérivent une **clé de session** : `HKDF(key, sel = nonce, info = "neuronedb:shared:" ‖ clientId)`.
3. Le suiveur prouve qu'il a la clé : `mac = HMAC(clé de session, "hello")`. Une preuve fausse donne `denied`, et `open` échoue en `WRONG_KEY`.
4. Toutes les requêtes et réponses qui suivent sont **chiffrées en AES-256-GCM** avec la clé de session, et un compteur pour nonce.
   - Le compteur est strictement croissant dans chaque sens : un message rejoué ou réordonné est rejeté.
   - Un message qui ne se déchiffre pas est ignoré, et compté.
   - Ce chiffrement réutilise le code WebCrypto du moteur.
5. À la relève, chaque suiveur refait `hello` auprès du nouveau meneur, avec un nouveau nonce et une nouvelle clé de session.

**Base en clair** : pas de défi ni de chiffrement des messages. C'est cohérent : la base elle-même se lit en clair sur l'OPFS de l'origine.

**Hors menace** : un script qui a la DEK, par exemple un plugin dans un onglet déverrouillé. Il lit déjà la base par l'instance de l'hôte (INTEGRATION §4).

### 4.7 Fermeture

- `close()` d'un suiveur : envoie `bye` et libère son verrou de client.
- `close()` du meneur :
  1. il finit sa file ;
  2. il ferme la base ;
  3. il libère le verrou principal.
  - Le suiveur suivant prend la relève (§4.5).

### 4.8 Versions différentes entre onglets

Après une mise à jour de ZN, deux onglets peuvent tourner sur deux versions du moteur.
- `hello` porte la version du protocole et le format de stockage.
- Si l'un ou l'autre diffère, le suiveur reçoit `denied {reason: 'version'}`, et `open` échoue avec un message « Recharger les autres onglets ».
- Seul le meneur fait la migration de format (`upgrade`, `browserFactory.open`). Un suiveur ne migre jamais.

### 4.9 Points à vérifier avant d'écrire le code

- **Un meneur gelé** (onglet en arrière-plan, économiseur de mémoire) :
  - Je pense, sans l'avoir vérifié, que Chromium ne gèle pas un onglet qui tient un Web Lock. C'est à tester, et à tester dans Firefox.
  - `steal: true` ne libère pas les fichiers OPFS (handles synchrones) d'un Worker gelé.
  - Le délai d'attente du §4.3 doit donner une erreur claire.
- **Coût du clonage** par `BroadcastChannel` : à mesurer sur un `bulkLoad.add` lancé depuis un suiveur, et sur une vue de 4 000 documents (`DETAIL_LIMIT`).
- **Doc moteur** : rouvrir DESIGN décision 11 et la ligne 437, et compléter INTEGRATION §4 et le tableau des erreurs avec `UNKNOWN_OUTCOME`.

## 5. ZN : accès à un référentiel

### 5.1 Pool

Ajouter à `src/db/neuronedbPool.ts`, ou dans un module voisin `referentialPool.ts` :
- `withReferential(id, fn)` : ouvre la base `znref-<uuid>` en `shared: true` avec `encryptionKey()`, et la garde ouverte tant qu'une lecture l'utilise.
  - Il ne la ferme pas après chaque appel : les `idSet` en dépendent. Les lectures en cours sont comptées ; la base se ferme 5 s (`referentialIdleMs`) après la dernière, ou dès que l'onglet passe en arrière-plan (`closeIdleReferentials`, sur `visibilitychange` caché), pour qu'un autre onglet puisse la supprimer, la remplacer ou la rechiffrer. La lecture suivante la rouvre ; les `idSet` sont alors refaits.
  - Il la ferme aussi à la fermeture de l'onglet, à la suppression du référentiel ou au changement de clé.
  - Le handle n'est valable que le temps de `fn`.
- Sur `onLeaderChange`, vider le cache `dataLakeIdSet` de ce handle et relancer la vue en cours.
- Erreurs :
  - `WRONG_KEY` : même message que pour un dossier ;
  - `CLOSED` après le délai d'attente : « Référentiel injoignable (autre onglet) » ;
  - `UNKNOWN_OUTCOME` sur une correction : relire la ligne et la montrer, sans rejouer en silence.

### 5.2 Nettoyage et effacement

- `sweepOrphans` :
  - Une base `znref-*` sans entrée dans `referentials` est supprimée.
  - Une entrée sans base est supprimée, avec ses rattachements et ses copies du registre.
  - Le filtre `startsWith('zn-')` existant doit rester tel quel : `znref-` ne le vérifie pas.
- `clear()` (effacer tout) : supprime aussi les référentiels et les trois tables. Le reçu de purge doit les nommer.
- `deleteDossier` : supprime les entrées `dossierReferentials` et `referentialCopies` du dossier, jamais la base d'un référentiel.

### 5.3 Chiffrement

- `reencryptStorage` (`storageSelect.ts:376`) parcourt aussi `referentials`. Il recopie chaque base sous `-b` avec la nouvelle clé, comme `pool.rekey`, puis met à jour `encrypted`.
  - Le référentiel est fermé dans tous les onglets avant : la relève ne doit pas rouvrir l'ancienne base pendant la copie.
  - Tant qu'un autre onglet tient un référentiel, le changement de clé est refusé avec un message qui nomme la cause : « Fermer les autres onglets de ZeroNeurone » (D7). Pas de message `closing` en v1.
  - Ce contrôle est fait avant toute migration (Dexie, Y.js, OPFS), à l'activation comme à la désactivation : un refus ne laisse rien de migré. `rekey` le refait avant sa copie.
- `unfinishedEncryption` et `finishEncryption` incluent les référentiels.
- La vérification de la place libre (`StorageFullError`) compte leur taille.

### 5.4 Cible des vues et des requêtes

- `tabStore.dataLake: boolean` devient `dataLake: null | { kind: 'dossier' } | { kind: 'referential'; id: string }`.
  - `dataLakeViewport` et `dataLakeLayout` restent par session, avec une valeur par cible : `dataLakeKept`, indexé par `lakeKey`, les garde pour la cible quittée.
  - Quitter une cible (fermeture ou autre cible) vide ce qui avait été lu d'elle : zone, filtre de tag, sélection, navigateur temporel, élément montré dans le panneau.
- `queryStore.massTarget: boolean` (`queryStore.ts:51`) suit le même type.
  - `queriesMass` (l.279) et l'abonnement l.619 se règlent sur `dataLake !== null`.
  - `useMassQuery.plan(dossierId, ast, text)` (appelé à `queryStore.ts:420` et `massQuery.ts:106`) reçoit la cible en plus du `dossierId`.
  - Le cache `keysCache` et l'état `dossierId` de `useMassQuery` (`massQuery.ts:100-106`) prennent une clé `dossierId + cible`.
- `SavedQuery` (`types/index.ts:494`) reçoit un `target?` optionnel. S'il est absent, la requête vise le graphe ou le DataLake du dossier, comme aujourd'hui.
- `useDossierMass` lit les comptes par la clé de la cible (`lakeKey` : l'id du dossier, ou `ref:<id>`). Il n'y a pas de `useReferentialMass` : les caches indexés par cette clé sont séparés par cible.
- Depuis l'étape 3, on copie les lignes d'un référentiel dans le graphe (§5.5), par tous les chemins du DataLake du dossier : cases et boutons Ajouter, menu de point, Ctrl+clic et rectangle. Une ligne y est dite « dans le graphe » quand le graphe en a une copie venue de ce référentiel.
- Depuis l'étape 4, une vue de référentiel permet aussi les corrections (fiche, correction en masse depuis une requête, avec report sur les copies de ce référentiel dans le graphe) et la datation. La suppression de lignes et le vidage y restent fermés : une ligne supprimée casserait les copies des autres dossiers, et vider un référentiel relève de sa suppression depuis l'accueil (étape 6). Depuis l'étape 7, les actions des plugins qui déclarent `referentials: true` y sont proposées, leur contexte portant `referentialId` (§5.6). Les index de requête et les dispositions calculées, données dérivées, y restent permis.
- Une requête enregistrée sur un référentiel, appliquée, affiche ce référentiel et le vise (la vue suit la requête), s'il est au registre ; sinon la vue et la cible restent.
- Les services de lecture, de vue, de regroupement et de correction sont appelés avec le handle du référentiel. Leur code ne change pas, à deux exceptions près :
  - la mise à jour de `rev` (§3.1) ;
  - le `dossierId` des traces (§3.1).

### 5.5 Copie dans le graphe

`importedPromotion` reçoit la source en paramètre : `{ kind: 'dossier' }` ou `{ kind: 'referential', id }`.
- Pour un référentiel, il écrit `DataLakeRef` (§3.3).
- Il crée ou met à jour l'entrée `referentialCopies` avec `alignedAt = now`.
- Il cherche une copie existante avec la condition du §3.3.
- Code : `importedIdOf(el, source)` exige la source, si bien qu'aucun appel ne peut l'oublier. `copyOriginOf(el)` donne la ligne et le référentiel, et `originProperties(id, source)` écrit les deux propriétés. Les liens copiés portent aussi `DataLakeRef` : leurs groupes (`linkGroupId`) ne sont propres qu'à une base.
- L'entrée `referentialCopies` et le rattachement s'écrivent en un seul point, `recordCopies` (`src/services/referentialCopies.ts`), pour les copies nouvellement créées seulement : une copie déjà là garde son `alignedAt`. `reconcileCopies` fait la réconciliation du §3.2 une fois par ouverture, après le premier rendu (`DossierPage`). Seuls les éléments ont une entrée, pas les liens. Une copie d'un référentiel absent du registre n'en reçoit pas et ne rattache rien.
- `copyUpdate` (`graphCopies`) ne touche que les copies du DataLake du dossier. `api.datalake.originOf` ne voit que celles-ci aussi : `api.datalake` reste par dossier (§5.6).
- « Localiser dans le DataLake », sur une copie de référentiel, ouvre ce référentiel et y montre la ligne. L'entrée n'est pas proposée si le référentiel n'est plus au registre.
- Conséquence voulue : une même ligne importée dans le DataLake du dossier et dans un référentiel (mêmes ids, calculés depuis le même champ) peut avoir deux copies dans le graphe, une par source.

### 5.6 Plugins

- `DataLakeRowActionContext` (`types/plugins.ts:158-161`), aujourd'hui `{ dossierId, rowType }`, reçoit `referentialId?: string`.
  - Il est absent pour le DataLake du dossier.
  - C'est un ajout, sans changement de contrat. Le documenter dans `plugin-development-{fr,en}.md`.
  - Mise en œuvre (étape 7) : une action n'est proposée sur les lignes d'un référentiel que si elle déclare `referentials: true` (`DataLakeRowAction`). Un plugin écrit avant chercherait la ligne dans le DataLake du dossier, où une autre ligne peut porter le même id. Sans ce champ, rien ne change pour lui. Le filtre est dans `actionsFor`, et le contexte est construit par `rowActionContext` à partir de la clé du DataLake montré.
- `api.datalake` reste par dossier. Un plugin ne lit ni n'écrit un référentiel en v1.
  - Depuis le contrat 7, un plugin lit les référentiels rattachés au dossier. Décision du 2026-12-06 : il lit aussi celui que la vue DataLake du dossier ouvert affiche, sans que cela le rattache (D2 inchangé) ; dès que la vue le quitte, ses lectures sont refusées s'il n'est pas rattaché (`readableReferentials`).

## 6. Cycle de vie

| Action | Effet |
|---|---|
| **Créer** | Depuis l'onglet DataLakes de l'accueil (bouton « Nouveau DataLake » : nom puis fichier), un import en masse (`massImport`, `JsonMappingImportModal`) avec la cible « nouveau référentiel » (nom demandé). Crée l'entrée `referentials`, la base, le document `referential`. Appelle `requestPersistence()` avant l'écriture. |
| **Ré-importer** | Même chemin, avec la cible « référentiel existant ». `keepCorrections` garde les corrections, et `rev` est mis à jour pour chaque ligne réécrite. Avec « remplacer », une ligne déjà là garde ses champs corrigés et la valeur importée devient leur valeur d'origine (étape 4, `elementBatches`) ; cela vaut aussi pour le DataLake d'un dossier. |
| **Rattacher** | Automatique à la première copie d'une ligne du référentiel dans le graphe du dossier (D2), sans interface. Interroger un référentiel ne rattache pas. Ne touche que `dossierReferentials`. |
| **Détacher** | Pas d'action en v1. Le rattachement dure tant que le dossier a des copies du référentiel : à la réconciliation de l'ouverture (§3.2), un rattachement sans aucune copie est supprimé. |
| **Supprimer un dossier** | Retire ses rattachements et ses entrées de copies. Le référentiel reste. |
| **Supprimer un référentiel** | Un avertissement nomme les dossiers rattachés et leur nombre de copies, et propose « Exporter d'abord » comme `DeleteExportChoice`. Supprime ensuite la base (fermée dans tous les onglets, sinon refus clair), l'entrée et les deux tables liées. Les copies du graphe restent, avec leurs deux propriétés. |
| **Exporter un dossier** | Le référentiel n'est pas inclus. Le manifeste du ZIP liste `{ id, name }` des référentiels rattachés. À l'import, un avertissement dit lesquels manquent. |
| **Exporter un référentiel** | Format `dataLakeArchive` (`imported/` et `datalake.json`). `DataLakeMarker` reçoit `kind: 'referential'` et `referentialId`. Export Parquet inchangé. |
| **Importer un référentiel** | Si `referentialId` est connu, on remplace ou on annule, sans fusion, comme `DataLakePresentError`. Sinon on crée un référentiel. Un ZN plus ancien voit un DataLake ordinaire, ce qui est acceptable : `restoreDataLake` le charge dans un dossier. |

Mise en œuvre (étape 6) :
- **Export** : depuis une carte de l'onglet DataLakes de l'accueil ou depuis la page du référentiel (`/datalake/:id`), ZIP ou `.znzip` (mot de passe saisi deux fois), comme l'export du DataLake d'un dossier. Le marqueur `datalake.json` porte `kind: 'referential'` et `referentialId` (`exportDataLake`).
- **Import** : seulement depuis l'onglet DataLakes de l'accueil (« Importer une archive… »), avec déchiffrement d'un `.znzip`.
  - Le marqueur est validé avant toute écriture : `referentialId` doit être un UUID (il nomme une base), le nom est borné à 200 caractères, et le manifeste des lignes doit être présent (`referentialOfArchive`).
  - Une archive de DataLake de dossier y est refusée, avec un message qui renvoie vers le dossier.
  - Id inconnu : le référentiel est créé sous l'id de l'archive, pour que les copies des dossiers le retrouvent. Deux référentiels peuvent alors porter le même nom (ids différents) : rien ne l'empêche en v1.
  - Id connu : une confirmation nomme le référentiel en place. « Remplacer » remplit une nouvelle base (l'autre nom, `znref-<id>-b` ou `znref-<id>`), ouverte seule, puis le registre bascule sur elle et l'ancienne est supprimée (`replaceReferential`). En cas d'échec, l'ancienne reste intacte. Les rattachements sont gardés, et `alignedAt` repasse à 0 pour toutes les copies : chaque dossier les vérifie à sa prochaine ouverture.
  - Le document `referential` de la base est réécrit depuis le marqueur validé (`fillReferential`).
- **Archive de référentiel dans un dossier** : refusée avant toute écriture (`ReferentialArchiveError`), avec un message qui renvoie vers l'onglet DataLakes de l'accueil. Un dossier créé pour l'import est retiré.
- **Suppression** : l'avertissement nomme les dossiers rattachés et leurs copies, et propose « Exporter d'abord » (`DeleteExportChoice`). Avant de supprimer, la base est ouverte seule une fois (`probeReferential`) : si un autre onglet la tient, refus (`ReferentialBusyError`) et rien n'est supprimé. `NeuroneDB.delete` retire le manifeste avant les fichiers : sans ce contrôle, une base tenue ailleurs serait laissée à moitié supprimée.
  - Limite : entre le contrôle et la suppression, un autre onglet peut encore ouvrir la base. La fenêtre est courte, et elle n'est pas couverte.
  - Limite : l'avertissement lit les tables `dossierReferentials` et `referentialCopies`. Il ne connaît que les dossiers ouverts depuis leur dernière copie ou leur import.
- **ZIP d'un dossier** : `dossier.json` reçoit `referentials: [{ id, name }]`, déduit des `DataLakeRef` du graphe et non des tables. Un export caviardé vide les propriétés des éléments avant l'écriture : la liste est alors vide, aucun nom ne sort. À l'import, après les contrôles de volume, les référentiels des éléments retenus qui manquent au registre donnent un avertissement : 10 noms au plus, 80 caractères chacun, pris dans le ZIP (ou l'id pour un ZIP plus ancien). Les copies sont gardées telles quelles. Depuis l'accueil, l'avertissement reste affiché 1,5 s avant l'ouverture du dossier, comme les autres avertissements d'import.
- **Correction annexe** : `importMessage` ne trouvait pas une clé au pluriel (`_one`, `_other`) et affichait la clé brute. Il passe maintenant le nombre à `i18next.exists`, et le repli en français choisit la forme.

## 7. Copies des autres dossiers : signal et réalignement

Quand le dossier D s'ouvre et que D est rattaché au référentiel R :

1. Réconcilier `referentialCopies` avec le graphe (§3.2), puis lire les entrées de `[D+R]`.
2. `getMany` sur R, par paquets de 1 000 ids, et retenir les lignes dont `alignedAt = 0` ou `rev > alignedAt`.
   - Une ligne absente, supprimée du référentiel, est comptée à part.
3. Pour chacune, comparer les champs que la copie reprend (ceux de `copyUpdate` : label, tag, géo, source, notes, propriétés) entre la ligne et la copie.
   - Garder seulement celles qui diffèrent. Une copie déjà modifiée à la main dans le graphe est donc aussi signalée.
   - Pour celles qui ne diffèrent pas, aligner l'entrée sur la ligne lue (son `rev`), sinon elles seraient relues à chaque ouverture.
   - La liste montre l'écart champ par champ, pour que l'utilisateur voie ce qu'il écraserait.
4. S'il y en a, signaler le nombre et donner la liste avec, pour chaque copie :
   - l'élément ;
   - les champs qui diffèrent : valeur de la copie, puis valeur du référentiel ;
   - le dossier d'origine de la correction (`edited.<champ>.dossierId`), quand il existe.
5. Pour chaque copie choisie, ou pour toutes, le réalignement :
   - applique les valeurs de la ligne à l'élément, avec la même correspondance que la copie (`importedPromotion`) ;
   - le fait en une seule opération annulable (`historyStore`) ;
   - aligne l'entrée sur la ligne lue (son `rev`) ;
   - « Ignorer » aligne aussi l'entrée, sans toucher à l'élément.
6. Le signal ne bloque pas l'ouverture : il est calculé après le premier rendu.

Mise en œuvre (étape 5) :
- **Services** : `referentialDrift.ts` (comparaison, sans état) et `referentialAlign.ts` (`findDrifts`, `realign`, `ignoreDrifts`). La détection s'enchaîne sur `reconcileCopies` dans `DossierPage`, après le premier rendu.
- **Copie** : `recordCopies` pose `alignedAt = 0`. La copie est vérifiée une fois à l'ouverture suivante, ce qui couvre une correction faite depuis un autre onglet entre la lecture de la ligne et la copie.
- **Règle** : une copie est vérifiée si `alignedAt = 0` ou si `rev > alignedAt`. Une ligne sans `rev`, écrite avant l'étape 4, n'est donc vérifiée que si la copie n'a jamais été alignée.
- **Alignement** : il se fait sur la ligne telle qu'elle a été lue. Pour une copie identique, réalignée ou ignorée, `alignedAt` prend le `rev` lu, ou l'instant d'avant la lecture pour une ligne sans `rev`. Une écriture postérieure à la lecture sera donc vue.
- **Comparaison** : elle reprend la correspondance des deux chemins de copie (`addRowsToGraph`, `promoteImported`). Les propriétés `DataLake` et `DataLakeRef` d'une ligne ne sont ni comparées ni recopiées : elles désignent l'origine de la copie.
  - Un libellé vide vaut l'id de la ligne.
  - Le tag de la ligne doit figurer parmi ceux de la copie, et le tag remplacé par une correction ne doit plus y être.
  - Une date est comparée par instant.
  - Les propriétés comparées sont celles de la ligne, plus celles qu'une correction a retirées. Une propriété propre à la copie n'est ni comparée ni touchée.
- **Plusieurs éléments pour une ligne** (un élément dupliqué garde son origine) : chacun est comparé. L'entrée n'est alignée d'office que si tous sont identiques. Limite : réaligner ou ignorer l'un d'eux aligne l'entrée, et l'autre n'est plus signalé tant que la ligne ne change pas.
- **Limite** : le tag remplacé est la valeur d'origine de la trace. Après deux corrections du tag, l'intermédiaire n'est pas connu et reste sur une copie faite entre les deux.
- **Fenêtre** :
  - rien n'y est coché au départ, parce qu'une copie modifiée à la main y figure aussi ;
  - « Réaligner » est une seule action d'historique, et son annulation rend aussi les `alignedAt` d'avant ;
  - « Ignorer » n'entre pas dans l'historique ;
  - l'avis fermé, ou la fenêtre fermée sans agir, la liste n'est plus accessible avant la prochaine ouverture du dossier ;
  - les lignes disparues sont comptées sur une ligne de texte et ne déclenchent pas d'avis à elles seules.
- **Avis** : il reste affiché jusqu'à sa fermeture ou son action, et il est retiré quand on quitte le dossier.

Reportés (réponse « plus tard ») :
- Le remplacement à l'import et la datation écrivent sans écriture conditionnelle (`expect`), à la différence des corrections et de `dataLakeWrite` : une correction simultanée depuis un autre onglet peut être écrasée.
- Une correction ne prévient que l'onglet qui l'écrit (`dossierMassEdited`). Les vues déjà ouvertes dans un autre onglet (matrice, panneau, carte) ne se relisent pas d'elles-mêmes.

Forme du signal (D5) : un avis (toast) donne le nombre de copies qui diffèrent, avec une action qui ouvre la liste. Il ne bloque rien et n'ouvre aucune fenêtre de lui-même.

## 8. Décisions

Tranchées avec l'utilisateur le 2026-12-05.

| # | Sujet | Décision | Étape |
|---|---|---|---|
| D1 | Comment une copie dit de quel référentiel elle vient | Une seconde propriété visible, `DataLakeRef` (§3.3). `DataLake` garde l'id de la ligne, sans qualification | 3 |
| D2 | Rattacher un dossier à un référentiel | Automatique à la première copie, sans interface (`dossierReferentials`). Interroger ne rattache pas. Pas de « Détacher » en v1 : un rattachement sans copie tombe à la réconciliation de l'ouverture (§6) | 1-3 |
| D3 | Choix de la cible des vues et des requêtes | Un menu sur le bouton DataLake existant de la barre d'onglets : « DataLake du dossier », puis les référentiels. Aucun nouveau bouton | 2 |
| D4 | Création et liste des référentiels | Un onglet « DataLakes » sur l'accueil (`?tab=datalakes`, bouton « Référentiels » de la barre d'outils et de la page d'accueil) : une carte par référentiel (nom, comptes, dossiers rattachés, recherche, tri), créer, importer une archive, et par carte renommer, ré-importer, exporter, fusionner, supprimer. Un clic sur la carte ouvre la page `/datalake/:id` : titre modifiable, aperçu, dossiers qui en ont des copies, mêmes actions. Remplace la fenêtre « Référentiels » (décision du 2026-12-09) | 2 |
| D5 | Forme du signal des copies qui ont changé (§7) | Un avis (toast) avec le nombre, et une action vers la liste | 5 |
| D6 | Plafond des `idSet` en mode partagé (§4.4) | 16 par client, 64 au total, confirmés ou révisés par une mesure mémoire | 0 |
| D7 | Changement de clé avec des suiveurs ouverts (§5.3) | Refusé tant que d'autres onglets tiennent le référentiel, avec « Fermer les autres onglets de ZeroNeurone ». Pas de `closing` en v1 | 1 |
| D8 | Délai d'attente d'un suiveur (`sharedTimeoutMs`) | 30 s de silence du meneur, vérifié par un signal de présence et non par requête (§4.3). Confirmé le 2026-12-05 après mesure | 0 |

## 9. Fichiers concernés

NeuroneDB :
- `src/client/index.ts` : `shared`, `role`, `onLeaderChange`, transport abstrait de `Rpc`, élection, relève, défi.
- `src/worker/index.ts` : canal, état par client, libération, défi.
- `src/errors.ts` : `UNKNOWN_OUTCOME`.
- `docs/DESIGN.md`, `docs/INTEGRATION.md`.
- `tests/browser/` : nouveaux tests multi-onglets.

ZN :
- `src/db/storageDatabase.ts` : version 2, trois tables.
- `src/db/neuronedbPool.ts` (`sweepOrphans`, `clear`, `deleteDossier`), et `referentialPool.ts` à créer.
- `src/db/storageSelect.ts` : `reencryptStorage`, reprise du chiffrement.
- `src/db/importedData.ts` : `REFERENTIAL_ID_PROPERTY`, document `referential`.
- `src/services/dataLakeEdit.ts` (`rev`, `dossierId` dans les traces), `dataLakeWrite.ts` / `massImport.ts` (`rev`), `importedPromotion.ts`, `dataLakeArchive.ts`, `dossierPurge.ts`, `exportService.ts` / `importService.ts` (manifeste).
- `src/services/referentialAlign.ts` à créer : détection et réalignement du §7.
- `src/stores/tabStore.ts`, `queryStore.ts`, `src/types/index.ts` (`SavedQuery.target`), `src/types/plugins.ts`.
- Composants : accueil (onglet DataLakes : `HomeTabs`, `DataLakesTab`, `DataLakeCard`, `NewDataLakeModal`), page `DataLakePage`, `DataLakePreview` et `DataLakeActions` (hook `useDataLakeActions`), choix de la cible dans la barre d'onglets, liste du §7.
- i18n (11 langues), `user_doc/content/{fr,en}/`, `docs/plugin-development-{fr,en}.md`, `CHANGELOG.md`.

## 10. Étapes

Chaque étape est livrable seule, avec ses tests verts, `npx tsc -b` et `npm run build`.

0. **NeuroneDB, mode partagé** (§4), avec les tests navigateur du §11.
   - Mettre à jour `vendor/neuronedb-*.tgz` et noter le commit dans le message.
1. **Registre et cycle de vie bas niveau** : tables, préfixe `znref-`, `sweepOrphans`, `clear`, `deleteDossier`, chiffrement. Sans interface.
2. **Créer, ré-importer, interroger** un référentiel : cible des vues et des requêtes, accueil (onglet DataLakes puis page de détail, remplaçant la fenêtre initiale).
3. **Copie dans le graphe** : `DataLakeRef`, `referentialCopies`, mise en évidence, `copyUpdate` limité à la bonne source.
4. **Corrections** : `rev`, `dossierId` dans les traces.
5. **Signal et réalignement** (§7).
6. **Export et import** du référentiel, manifeste du dossier, suppression avec avertissement.
7. **Plugins** (`referentialId` dans le contexte), i18n, doc utilisateur, CHANGELOG.

## 11. Tests

NeuroneDB, tests navigateur sous Chromium et Firefox :
- Deux onglets, même base `shared` : le second est suiveur, et ses lectures et écritures passent. L'ordre des écritures est conservé.
- Fermeture brutale du meneur pendant :
  - une lecture : elle est renvoyée et aboutit ;
  - un `writeMany` : `UNKNOWN_OUTCOME`, et la base contient tout ou rien ;
  - un `bulkLoad` : `CLOSED`.
  - Dans les trois cas, le suiveur devient meneur.
- Un suiveur fermé brutalement : ses `idSet`, abonnements et images figées sont libérés.
- Une mauvaise clé côté suiveur donne `WRONG_KEY`.
- Un contexte qui écoute les canaux sans la clé ne lit aucune réponse en clair. Un message rejoué ou forgé est rejeté.
- Deux versions de protocole donnent `denied {reason: 'version'}`, et le suiveur ne migre pas la base.
- Une ouverture pendant une relève aboutit, grâce aux renvois de `hello`.
- Sans `shared`, le comportement reste celui d'aujourd'hui (`BUSY`).
- Une base de dossier et un référentiel ouverts dans le même onglet n'interfèrent pas.

ZN :
- **Non-régression critique** : avec un référentiel et sans dossier, `sweepOrphans` puis le redémarrage ne suppriment pas le référentiel.
- La suppression d'un dossier laisse le référentiel et ses lignes.
- La correction d'une ligne depuis le dossier A est vue par une requête du dossier B.
- Copie dans A et dans B, correction depuis A : à l'ouverture de B, le signal compte 1. Le réalignement applique la valeur, et une seconde ouverture ne signale plus rien.
- Un dossier réimporté depuis un ZIP, avec des copies du référentiel : la réconciliation crée leurs entrées, et seules celles qui diffèrent sont signalées.
  - `e2e/referential-align.spec.ts` le simule : copies posées dans le graphe sans entrée. `e2e/referential-archive.spec.ts` le fait avec un vrai ZIP (étape 6).
- La mise en évidence des copies : une copie du référentiel n'apparaît pas comme copiée dans le DataLake du dossier, et l'inverse non plus.
- Changement de clé avec un référentiel : rouvrable avec la nouvelle clé, et une interruption reprend proprement.
- Export puis import d'un référentiel : mêmes comptes. Import d'un dossier dont le référentiel manque : avertissement.

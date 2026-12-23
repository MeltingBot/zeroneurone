# Base illisible (CORRUPT) : reconstruire depuis le Y.Doc, récupérer le reste (v1)

Note de conception pour une implémentation à venir. Elle ne décrit pas du code existant.

Date : 2026-12-07. État du code de référence :
- ZN (copie de développement) : `main`, commit `448b3ba3` ;
- NeuroneDB : dépôt `neuronedb`, `main`, commit `84a2b22`.

Les décisions C1 à C6 (§6) ont été tranchées avec l'utilisateur le 2026-12-07, toutes sur recommandation. Le mode récupération (§7), ajouté le même jour, a ses décisions S1 à S6 tranchées aussi le 2026-12-07, toutes sur recommandation.

## 1. Besoin

Quand la base NeuroneDB d'un dossier (`zn-<dossierId>`) ne s'ouvre plus avec l'erreur `CORRUPT`, le dossier ne s'ouvre plus du tout. ZN affiche « Données du dossier illisibles sur cet appareil. Restaurez une sauvegarde. » (`common:errors.storage.CORRUPT`).

Or l'essentiel du dossier a une autre copie sur l'appareil : le Y.Doc. Le besoin est de rouvrir le dossier à partir de cette copie, sur décision de l'analyste, en lui disant avant ce qui est perdu.

## 2. Ce que NeuroneDB récupère seul

Vérifié dans le code du moteur :

| Mécanisme | Où | Limite |
|---|---|---|
| Deux emplacements du manifeste, essayés du plus récent au plus ancien | `storage/manifest.ts`, `Manifest.open` | Aucun des deux valide : `CORRUPT: Aucun manifeste valide`. |
| Fin de journal incomplète tronquée à l'ouverture | `delta/journal.ts` | Trame invalide suivie de trames valides, ou trame d'identité illisible : `CORRUPT`. |

Le reste donne `CORRUPT` sans repli : bloc chiffré refusé (étiquette GCM, AAD), segment ou index incohérent, lecture courte sur OPFS.

Le client n'offre que `open`, `copy`, `list` et `delete`. `OpenOptions` n'a aucune option de réparation. Une base en `CORRUPT` ne peut plus qu'être copiée brute ou supprimée.

La récupération ne peut donc venir que de ZN.

## 3. Ce que contient la base, et ce qui en a une autre copie

Tables du dossier (`DOSSIER_TABLES`, `db/storage.ts`) et collections du DataLake (`db/importedData.ts`), face aux racines du Y.Doc (`DOSSIER_ROOTS`, `services/yjs/rebuildYdoc.ts`) :

| Contenu de la base | Autre copie | Reconstruit depuis le Y.Doc ? |
|---|---|---|
| `elements`, `links` | Y.Doc `elements`, `links` (la référence) | Oui : `reconcileDexieMirror` réécrit déjà la copie depuis le store. |
| `comments`, `canvasTabs`, `reports` | Y.Doc `comments`, `tabs`, `reports` | Oui : lus par `readClosedDossierYDoc` (`dossierSnapshot.ts`), écrits dans la base vide (§5). |
| `views` | Aucune : la racine `views` du Y.Doc n'est jamais écrite (vérifié le 2026-12-08) | Non ; seulement par la récupération (§7). |
| `savedQueries` | Aucune dans le Y.Doc | Non ; seulement par la récupération (§7). |
| DataLake du dossier : `importedElements`, `importedLinks`, `importedLayout` et leurs index | Aucune | Non ; seulement par la récupération (§7). |

Hors de la base, et donc pas touchés par un `CORRUPT` : les fichiers joints (OPFS, `fileService`), les données des plugins (`pluginData`, Dexie), le registre `storageBases`, les DataLakes partagés (leurs propres bases `znref-…`) et l'historique récent des requêtes (`queryStore`).

Les sources citées ailleurs comme voies de récupération sont rarement là :
- la copie `zn-<id>-avant-migration` est supprimée dès que la migration réussit (`storageSelect.ts`, `browserFactory.open`) ;
- les lignes Dexie d'un dossier sont effacées une fois le dossier passé à NeuroneDB.

**Sauvegarde ZIP et DataLake.** La case **DataLake** de la fenêtre d'export est décochée par défaut (`ExportModal.tsx`, `withDataLake = false`). L'export depuis la carte de l'accueil, lui, inclut le DataLake (`exportDossierZip` → `exportService.exportDossier`, `withDataLake = true` par défaut). Un DataLake partagé a son propre export, dans la fenêtre des DataLakes partagés.

## 4. Où l'ouverture échoue aujourd'hui

`loadDossier` (`stores/dossierStore.ts`) épingle la base du dossier (`storage().pin`) **avant** d'ouvrir le Y.Doc. Un `CORRUPT` arrête donc l'ouverture avant que le Y.Doc soit lu. L'erreur est montrée par `storageErrorText`.

Le comptage de la carte (`dossierRepository.getStats`) et `totals` échouent aussi sur cette base.

## 5. Proposition

1. **Constat.** À l'ouverture, un `CORRUPT` sur la base du dossier affiche une fenêtre au lieu du seul message. Elle dit :
   - ce qui revient depuis le Y.Doc (§3) ;
   - ce qui est perdu : DataLake du dossier, requêtes enregistrées ;
   - qu'une sauvegarde ZIP avec DataLake, si l'analyste en a une, garde tout.
2. **Garde-fou.** La reconstruction n'est proposée que si le Y.Doc du dossier a du contenu (au moins un élément, ou la marque `_dexieMigrated`). Un Y.Doc vide reconstruirait un dossier vide.
3. **Copie brute d'abord.** Avant toute suppression, `NeuroneDB.copy(zn-<id>, <nom de la copie>)`, pour un examen ou un outil de récupération futur. Le nom doit échapper au balayage des bases orphelines (`sweepOrphans`), qui supprime toute base `zn-…` dont le dossier n'existe plus (C3).
4. **Reconstruction.** La base cassée est supprimée, une base neuve est créée sous le même nom et avec la même clé. Puis le dossier s'ouvre normalement : le Y.Doc est lu, et la copie est réécrite depuis lui. Pour les éléments et les liens, `reconcileDexieMirror` le fait déjà ; pour les autres tables, il faut une écriture complète (C4).
5. **Après.** Un message dit que le DataLake est à réimporter depuis ses fichiers d'origine, ou depuis une sauvegarde ZIP qui l'inclut.

Rien ne se fait sans l'analyste (« l'humain garde le contrôle ») : pas de reconstruction automatique.

## 6. Décisions (tranchées le 2026-12-07)

| | Question | Décision |
|---|---|---|
| C1 | Reconstruction proposée à l'analyste, ou faite seule à l'ouverture ? | Proposée, avec la liste de ce qui est perdu. |
| C2 | La copie brute est-elle gardée ? | Oui, si la place le permet ; sinon l'analyste choisit de continuer sans elle (le refus `QUOTA` existe déjà pour la migration). |
| C3 | Nom et durée de vie de la copie brute | `zn-<id>-cassee`, reconnue comme copie par `backupOf` (comme `-avant-migration`), supprimée avec le dossier ou depuis la fenêtre Stockage. |
| C4 | Tables autres qu'éléments et liens | Réécriture complète depuis le Y.Doc à la reconstruction (commentaires, onglets, rapport, vues). |
| C5 | Dossier partagé (collaboration) | Même chemin : le Y.Doc local est réalimenté par les pairs, la base suit. |
| C6 | La carte d'un dossier en `CORRUPT` sur l'accueil | Elle garde ses derniers comptes connus (`storageBases.last`), comme pour `BUSY`, et l'ouverture mène au constat. |

## 7. Mode récupération (recovery) : ce qui reste d'une base cassée

La reconstruction du §5 rend le graphe depuis le Y.Doc, mais pas ce qui n'existe que dans la base : le DataLake du dossier et les requêtes enregistrées. Un DataLake partagé (`znref-…`) n'a pas de Y.Doc du tout. Pour eux, la seule voie hors sauvegarde est de lire ce qui reste lisible dans la base cassée. NeuroneDB ne le sait pas faire aujourd'hui (§2) : c'est un ajout au moteur.

### 7.1 Ce que la structure de la base permet

D'après le code du moteur (`storage/segment.ts`, `storage/cache.ts`, `crypto/cipher.ts`, `delta/journal.ts`) :
- le manifeste liste les segments de chaque collection et, pour chacun, ses fichiers par rôle (`SegmentMeta.files`) et ses index annexes (`SegmentMeta.indexes`) ;
- les documents (ids triés, corps JSON) sont dans des fichiers à part des index (champs, n-grammes, points, périodes) ;
- d'un lien, l'id de ses bouts et sa date ne sont pas dans son corps : ils se reconstruisent à partir des fichiers propres aux arêtes (dictionnaire des nœuds, CSR, `docPos`) ;
- chaque fichier est lu par blocs (64 Kio à la création), chacun scellé à part : AES-GCM pour une base chiffrée, CRC-32 pour une base en clair. Un bloc abîmé est donc repéré dans les deux cas (`Bloc refusé`) ;
- le journal (delta) garde les écritures depuis le dernier vidage en segment (au plus 50 000 lignes par défaut).

### 7.2 Ce qui se récupère, selon l'endroit cassé

| Où est la casse | Récupération |
|---|---|
| Un fichier d'index seulement | Totale : les index se reconstruisent à partir des documents. |
| Les corps des documents d'un segment | Partielle : les documents dont le corps tombe dans un bloc abîmé sont perdus, les autres non. |
| Les ids ou les offsets d'un segment | Partielle : probablement tout ce segment perdu, les autres segments lisibles. |
| Les fichiers d'arêtes d'un segment de liens | Partielle : les liens de ce segment perdent leurs bouts et leur date ; ils sont écartés, écartés et comptés (S5). |
| Le journal, au milieu | Partielle : les écritures après la cassure sont perdues, tout ce qui est déjà en segments reste. |
| Les deux emplacements du manifeste, base chiffrée | Aucune : la clé des données est rangée, chiffrée, dans le manifeste. |
| Les deux emplacements du manifeste, base en clair | Pratiquement aucune : les fichiers restent, mais leurs noms sont opaques et leur description est dans le manifeste. |

Ce découpage vient de la lecture du code. Il est à confirmer par des essais sur des bases abîmées volontairement (§9). Les corrections faites à la main sur les lignes (`rev`) sont dans les documents : elles reviennent avec eux.

### 7.3 Proposition

**Dans NeuroneDB.** Une fonction statique, à côté de `copy` :

```ts
NeuroneDB.recover(from: string, to: string, opts: { key?: Uint8Array }): Promise<RecoveryReport>
```

- Elle lit `from` sans jamais l'écrire, et remplit une base neuve `to`, avec la même clé.
- Manifeste : le meilleur des deux emplacements, comme `Manifest.open`. Aucun lisible : échec `CORRUPT`, rien d'écrit.
- Pour chaque collection, segment par segment : les documents dont l'id et le corps se lisent sont recopiés. Un bloc refusé fait sauter les documents qu'il porte, pas le segment entier quand les offsets se lisent.
- Journal : les trames valides jusqu'à la première invalide, appliquées par-dessus les segments.
- Les déclarations d'index du manifeste sont redéclarées sur `to` ; les index se reconstruisent à partir des documents.
- Elle rend un compte rendu : par collection, documents recopiés et perdus, segments sautés, journal coupé ou non.

**Dans ZN.**
- **Dossier** : la fenêtre de constat (§5) propose aussi « Tenter de récupérer le DataLake et les requêtes enregistrées ». La récupération lit la copie brute `zn-<id>-cassee` (C3), jamais la base d'origine. Dans la base neuve, les collections du DataLake et `savedQueries` viennent de la récupération ; les tables du graphe viennent du Y.Doc, qui fait référence (S2).
- **DataLake partagé** : même récupération depuis la fenêtre des DataLakes partagés. Sa base n'a pas de Y.Doc : tout vient de la récupération.
- **Compte rendu à l'analyste** : lignes récupérées, comparées aux derniers comptes connus (`storageBases.last.lake` pour un dossier, le registre pour un DataLake partagé).

### 7.4 Décisions (tranchées le 2026-12-07)

| | Question | Décision |
|---|---|---|
| S1 | Où vit la récupération ? | Dans NeuroneDB (`NeuroneDB.recover`) : il connaît le format, ZN n'en lit aucun fichier. |
| S2 | Base d'un dossier : que prendre de la récupération ? | Le DataLake et les requêtes enregistrées ; le graphe vient du Y.Doc. |
| S3 | Quand le proposer ? | Dans la fenêtre de constat, au choix de l'analyste, sur la copie brute. |
| S4 | DataLakes partagés | Oui, depuis leur fenêtre, avec le même compte rendu. |
| S5 | Liens dont les bouts sont perdus | Écartés, et comptés dans le compte rendu : un lien sans bouts ne se montre nulle part. |
| S6 | Récupération partielle : garder le résultat ou non ? | Montrer le compte rendu, puis l'analyste garde le résultat ou repart d'une base vide (réimport). |

### 7.5 État (2026-12-07)

Fait, en version minimale :
- **NeuroneDB** (branche `feat/recover`) : `NeuroneDB.recover(from, to, { key })` et `RecoveryReport`, en lecture seule sur la base cassée. Segments ouverts sans leurs index ni leurs bornes ; lots refusés coupés en deux jusqu'au document ; journal lu jusqu'à sa première trame invalide. Index redéclarés ; masques perdus : écriture dans l'ordre des segments, la plus récente version gardée. Tests unitaires du §9 en clair et chiffré (`tests/unit/recover.test.ts`).
- **ZN** : pool (`recoverDossier`, `keepRecovered`, `discardRecovered`), copie brute `<base>-cassee` épargnée par `sweepOrphans`, effacée avec le dossier et au changement de chiffrement (sinon lisible sous l'ancienne clé ; décidé le 2026-12-08). Bouton sur l'écran « illisible » quand l'erreur est CORRUPT, compte rendu, Garder / Annuler. E2E `e2e/neuronedb-recovery.spec.ts`.
- **Écart à S2, décidé le 2026-12-07** : toutes les tables lisibles sont gardées, graphe compris. À l'ouverture, ZN ne réécrit depuis le Y.Doc que les éléments et les liens ; les onglets, vues, rapports et commentaires gardent ce qui s'est lu, tant que le §5 n'existe pas.

- **Dossier qui s'ouvre, DataLake abîmé** (décidé le 2026-12-08) : un bloc de corps ou d'index abîmé laisse la base s'ouvrir ; seules les lectures du DataLake refusent (`CORRUPT`), et elles n'affichaient rien (avertissements en console, canevas et panneau vides). Le pool prévient (`onCorrupt`, autour du `fn` de `withBase`, jamais à l'ouverture) ; le panneau DataLake du dossier affiche alors, à la place de sa liste, le texte `CORRUPT` et « Tenter de récupérer le DataLake ». Le dossier est fermé (`leaveForRecovery`), la récupération démarre, le compte rendu s'affiche ; Garder, Annuler ou un échec rouvrent le dossier. E2E `e2e/neuronedb-recovery-open.spec.ts`.
- Constaté : `docBytes` ne porte que les ids triés ; un de ses blocs abîmé perdait tous les documents dont il porte l'id (2000 ids courts tiennent dans un bloc de 64 Ko). Décidé le 2026-12-08 : ZN récupère avec `renameLostIds` (NeuroneDB, décision 40) ; ces lignes reviennent sous l'id des bornes du segment (une sur 64) ou un id neuf `recovered-…`, comptées à part dans le compte rendu (« Lignes gardées sous un nouvel identifiant »). Ce qui les désignait par leur ancien id (liens du DataLake, copies dans le graphe) ne s'y rattache plus ; une version supprimée ou remplacée depuis peut revenir. Celles du graphe s'effacent à la réécriture depuis le Y.Doc.

- **Repartir d'une base vide (S6, §5), décidé le 2026-12-08** : sur l'écran « illisible », après le compte rendu ou un échec de la récupération (« Rien n'a pu être récupéré » : manifeste perdu), « Repartir d'une base vide », avec ce qui est perdu (DataLake, requêtes enregistrées, vues). Proposé seulement si le Y.Doc a des éléments (§5.2). Copie brute gardée (faite si la récupération ne l'a pas faite), base vide préparée à l'autre nom (`emptyRecovered`), gardée (`keepRecovered`), puis éléments, liens, commentaires, onglets et rapport écrits depuis le Y.Doc fermé (`services/dossierRebuild.ts`). E2E `e2e/neuronedb-rebuild.spec.ts`. La fenêtre de constat du §5 se réduit à cet écran : pas de fenêtre à part.

- **DataLakes partagés (S4), fait le 2026-12-08** : dans la fenêtre des DataLakes partagés, l'aperçu d'un DataLake dont la base est refusée (`CORRUPT`) cède la place à « Données du DataLake illisibles » et « Tenter de récupérer le DataLake » (`ReferentialRecovery`). Copie brute `znref-<id>-cassee`, récupération dans l'autre nom de base (`recoverReferential`), même compte rendu (`RecoveryReportLines`), Garder (le registre bascule, comptes mis à jour, vues relues) ou Annuler. La copie part avec le DataLake partagé et au changement de chiffrement. E2E `e2e/neuronedb-referential-recovery.spec.ts`.

- **Avancement, décidé le 2026-12-08** : une récupération de 1 M de lignes dure autant qu'un chargement (environ une minute, 6 min pour 5 M, plus quand les masques sont perdus) ; sans signe de vie, l'écran semblait bloqué. NeuroneDB `recover` accepte `onProgress` (décision 41, branche `feat/recover-progress`) : documents traités sur ceux des segments ouverts plus le journal. Le pool et `storageSelect` le passent ; `RecoveryProgressLine` affiche « Récupération… n / total » et « Sur un gros DataLake, cela peut prendre plusieurs minutes. », sur l'écran du dossier et dans la fenêtre des DataLakes partagés. La copie brute qui précède n'a pas de compteur : mesurée dans le navigateur (NeuroneDB, `bench:recover`, base chiffrée de 1 M de lignes, 79 Mo), elle dure 0,3 s sous Chromium et 1,6 s sous Firefox, contre 105 s et 240 s pour la récupération (le chargement en masse : 95 s et 244 s). Le premier avancement arrive en moins de 250 ms. Base abîmée (premier bloc des corps, ou des ids avec `renameLostIds`, de chaque segment), même banc : 103 à 106 s sous Chromium, 242 s sous Firefox, comme une base saine. Vérifié en e2e (`neuronedb-recovery-open` : le compte atteint son total).Restent : le lien pour les plugins, l'export depuis la carte de l'accueil et l'import (décidé le 2026-12-08 : rien de plus ; ouvrir le dossier puis son DataLake y mène) ; un DataLake partagé n'offre sa récupération que depuis sa fenêtre. Le lien (`LakeRecoverLink`) est dans le panneau DataLake, sous les échecs du panneau de requêtes (résultats, groupes) et sous celui de `DataLakeLookup` ; dans une session partagée, il demande d'abord la confirmation de « Retour » ; le dossier reprend la session à sa réouverture quand ses clés de partage sont gardées. Le panneau et l'écran de récupération disent « Données du DataLake illisibles » (`dossier.recovery.lakeUnreadable`). Les plugins, l'export depuis la carte de l'accueil et l'import lèvent le drapeau sans offrir le lien. Testés en e2e : Garder, Annuler, échec (base cible prise : BUSY dit, dossier rouvert), le lien sous l'échec d'une requête du panneau de requêtes (`neuronedb-recovery-open`), la confirmation en session partagée : annulée, le dossier reste dans sa session ; confirmée, la récupération tourne ; abandonnée, le dossier rouvert reprend sa session (`neuronedb-recovery-shared`, relais local). Le lien sous l'échec des groupes et celui de `DataLakeLookup` le sont aussi ; chaque test vérifie que l'échec vient du bloc abîmé. Constaté en les écrivant : un premier bloc abîmé faisait échouer toute requête sur le DataLake, même sur des lignes intactes, parce que le panneau lit d'abord un échantillon des premières lignes (`massKeys`, gardé en mémoire jusqu'au rechargement). Corrigé le 2026-12-08 (signal ciblé, décidé ce jour) : `massKeys` passe ce refus (CORRUPT seulement ; toute autre erreur remonte), l'échantillon est alors celui pris sur le canevas ; une requête servie par ses index répond sur les lignes lisibles, une requête qui lit le bloc abîmé échoue toujours en proposant la récupération. Le refus est dit quand même (`noteRefusedRead`, `src/db/refusedReads.ts`) : `withBase` du pool lève le drapeau du dossier comme pour un refus qui l'atteint, et le panneau DataLake propose la récupération dès son ouverture, comme avant. Seul ce refus-là est signalé ; les autres lectures rattrapées (échantillon `inBox`, facettes) restent silencieuses. Testé : `imported.test.ts` (clés lues du reste, refus dit, autre erreur remontée) et e2e `neuronedb-recovery-open` (premier bloc abîmé, une requête servie par un index répond).

## 8. Hors périmètre v1

- Un Y.Doc lui-même illisible.
- Les deux emplacements du manifeste perdus (§7.2).
- Une réparation sur place : la récupération écrit toujours une base neuve, la base cassée n'est jamais modifiée.

## 9. Tests à prévoir

- **Unitaire** (pool de bases) : une base dont les deux emplacements du manifeste sont abîmés donne `CORRUPT` ; la reconstruction garde la copie brute et rouvre une base neuve ; `sweepOrphans` ne supprime pas la copie.
- **Unitaire** (NeuroneDB, `recover`), en clair et chiffré, sur une base abîmée volontairement :
  - bloc d'un index : tous les documents recopiés ;
  - bloc de corps : seuls les documents de ce bloc perdus, et comptés ;
  - offsets d'un segment : ce segment sauté, les autres recopiés ;
  - journal cassé au milieu : écritures jusqu'à la cassure ;
  - un emplacement du manifeste abîmé : comme une base saine ; les deux : `CORRUPT`, rien d'écrit.
- **E2E** :
  - dossier avec éléments, liens, commentaires et vue ; base abîmée sur OPFS ; à l'ouverture, constat, reconstruction acceptée, dossier rouvert avec le même contenu, DataLake vide ;
  - même cas avec récupération demandée : DataLake et requêtes enregistrées revenus, compte rendu affiché.

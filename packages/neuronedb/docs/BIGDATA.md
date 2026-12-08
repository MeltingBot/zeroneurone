# NeuroneDB — Réorientation : un moteur relationnel-vectoriel

Statut : note de réflexion du 2026-11-07, gardée pour son raisonnement et ses bancs. L'option B a été retenue par les bancs du §9 (DESIGN, décision 1) et elle est implémentée dans `src/` ; [DESIGN.md](DESIGN.md) fait foi pour l'état actuel.

## 0. Principe cible

> **La relation est la donnée. Elle est stockée nativement sous forme vectorielle, de sorte que chercher (exact) et découvrir (ressemblance) soient la même algèbre, appliquée au même stockage chiffré, et exécutée sur le poste par un noyau compact.**

1. **L'unité, c'est la relation, pas le document.** Un événement (un appel, un bornage, une transaction) est une entrée d'un tenseur creux (qui, avec qui, quand, où). Les entités ne sont que des indices dans ce tenseur.
2. **Une seule représentation.**
   - Un ensemble d'entités est un vecteur creux.
   - Une relation est une matrice.
   - L'espace et le temps sont des dimensions du tenseur.
   - Une ressemblance est un vecteur dense, dérivé de ces matrices.
   - Il n'y a pas quatre moteurs (graphe, géographie, temps, texte) ayant chacun ses index : **un index n'est qu'une tranche ou une projection du même tenseur.**
3. **Une seule algèbre.** Une requête exacte est un produit creux masqué ; une découverte est un produit de projections. Le noyau et le planificateur sont les mêmes pour les deux.
4. **Le stockage suit la représentation.** Les segments en colonnes immuables sont des tranches du tenseur par période. Le chiffrement est natif et s'applique à ces blocs.
5. **Le calcul va aux données et reste borné.** Tout tourne dans le navigateur ; aucune requête ne matérialise plus que sa réponse.
6. **Le moteur calcule, l'hôte décide.** Les résultats sont des lectures, jamais des écritures.
7. **Tout résultat s'explique.** Une ressemblance, une statistique ou un motif renvoie les événements qui le fondent (§4.4).

### Positionnement

Aucune des briques n'est nouvelle :
- l'algèbre creuse vient de GraphBLAS ;
- les segments en colonnes, de Druid et ClickHouse ;
- les plongements sans apprentissage, de FastRP ;
- le chiffrement authentifié par bloc, de SQLCipher et des systèmes de fichiers chiffrés.

**Ce qui est nouveau, c'est leur réunion.** À notre connaissance (au 2026-11-07), aucun moteur embarqué dans un navigateur ne combine :
- une représentation tensorielle des relations, de l'espace et du temps ;
- des requêtes exactes et des requêtes de ressemblance sur le même stockage ;
- le chiffrement de tout le format, index compris.

C'est l'intérêt du projet, et c'est aussi son risque : aucune implémentation de référence ne permet de se comparer. D'où la règle : **chaque brique est validée par un banc** sur le jeu simulé et sa vérité de terrain (§9) avant d'être construite pour de bon.

## 1. Pourquoi revoir la v0

La v0 du DESIGN (§4 et §5) traite NeuroneDB comme une base transactionnelle : SQLite, B-tree, lignes, avec des index ajoutés par-dessus et un chiffrement greffé par un VFS. Les bancs P0 (DESIGN §7.1, `bench/results/2026-10-19-*`) montrent les limites de cette approche :

- **Le seuil de référence n'est atteint par aucune configuration.** Q2 à 2 sauts sur toute l'année : 164 ms au mieux (SQLite en import en masse, Chromium), pour 100 ms visés.
- **Q3 dépasse largement son seuil** : de 2,2 à 11,5 s, pour 500 ms. Les parcours en largeur s'effondrent sur les nœuds très connectés.
- **Le volume sur disque est élevé** : 1 503 Mo pour 5 M d'appels, 2 M de positions et 1 M de messages.
- **L'import n'est acceptable qu'en mode « masse »**, avec les index construits après le chargement (157 à 179 s). Avec des index maintenus ligne par ligne, il faut de 33 à 59 min.
- **Le build officiel de SQLite WASM ne chiffre pas.** Il faudrait un VFS maison, c'est-à-dire du code qui écrit des pages, ce qui est le risque n°1 du DESIGN (§9), ou un build tiers.

Or la charge visée est **analytique** et non transactionnelle :
- un **gros volume importé**, écrit une fois puis seulement lu ;
- de **petites retouches**, que l'hôte fait passer par sa propre surcouche d'édition (un CRDT, par exemple).

Les moteurs analytiques (Druid, ClickHouse, Lance, Tantivy) traitent ce cas avec des **segments immuables en colonnes, munis d'index statiques**, et un petit delta modifiable. Cette note transpose ce modèle au navigateur, en y ajoutant le modèle vectoriel du §0.

**Ce qui ne change pas** : l'API publique du DESIGN (`neighbors`, `inWindow`, `similar`, `subscribe`…), à l'exception de quelques ajouts (§6). NeuroneDB reste défini par son API, pas par son stockage.

## 2. Modèle de stockage

- **Segments immuables, partitionnés par période** (mois ou semaine, à mesurer). Ils sont écrits à l'import, puis jamais modifiés.
- **Delta** : la partie modifiable (ajouts, retouches, suppressions logiques), fusionnée à la lecture. Au-delà d'un seuil, il est vidé dans un nouveau segment, et des compactions fusionnent ensuite les segments. C'est la structure d'un arbre LSM, mais la partie modifiable reste petite.
- **Le delta est l'endroit où la durabilité compte le plus**, puisque c'est là que les écritures se font sur place. Deux options, à départager par le banc 6 du §9 :

  | | **D1 : SQLite3MultipleCiphers** (hypothèse de départ) | **D2 : journal maison** (repli) |
  |---|---|---|
  | Principe | une petite base SQLite chiffrée par le moteur lui-même (données, index, journal) | une memtable plus un journal chiffré en ajout seul : trames (longueur, AEAD), validation groupée, rejeu à l'ouverture |
  | Durabilité | celle de SQLite, éprouvée | notre code, simple mais à éprouver (tests de crash, fuzzing) |
  | Chiffrement | natif à SQLite3MultipleCiphers, ChaCha20-Poly1305 par défaut, clé brute de 32 octets (`PRAGMA key = "x'…'"`), qui sera une sous-clé dérivée de la clé de données (§6) | celui du noyau (§6) |
  | Sur OPFS | VFS SAH-pool, en journal *rollback* (SAH-pool n'a pas la mémoire partagée qu'exige le WAL) ; un usage en wasm32 est constaté dans une crate Rust, mais pas vérifié chez nous | `SyncAccessHandle` directement |
  | Coût | un second module WASM (environ 1 Mo), deux formats sur disque, un build tiers maintenu par une seule personne | du code de durabilité à notre charge |

  **À vérifier pour D1** :
  - le build WASM officiel de SQLite3MultipleCiphers et sa licence ;
  - son fonctionnement sur `opfs-sahpool` dans Chromium et Firefox ;
  - la clé brute ;
  - les tests de crash du DESIGN (§7, P1) ; *réponse (§9.4) : atomicité et durabilité tenues après arrêt du Worker et SIGKILL du navigateur ; coupure de courant et quota non testés* ;
  - ce qui reste en clair, au regard de la promesse « aucun octet en clair » du §6 : selon le chiffre retenu, SQLite3MC peut-il laisser en clair l'en-tête de la page 1 (« SQLite format 3 ») ? Le VFS SAH-pool écrit-il en clair, en tête de chaque fichier OPFS, le chemin logique de la base ? Si oui, il faut le nuancer au §6 et le ranger avec les fuites de métadonnées. *Réponse (§9.3) : avec une clé, l'en-tête SQLite n'est pas en clair, mais le chemin logique l'est.*

  Si D1 passe ces tests, la durabilité du delta reste confiée à SQLite, et notre propre code de durabilité se réduit aux segments immuables et au manifeste.
- **Manifeste versionné** : il liste les segments vivants et la position atteinte dans le journal.
  - Il est écrit sur deux emplacements alternés, avec un numéro de génération. À l'ouverture, on prend le plus récent qui soit valide.
  - On n'a besoin ni de renommage atomique ni de VFS.
- **Durabilité** : un segment ou le résultat d'une compaction est écrit entièrement, puis publié par le manifeste. Un crash ne laisse donc que :
  - des fichiers orphelins, supprimés à l'ouverture ;
  - une queue de journal tronquée, ignorée à partir de la première trame invalide.
- **Petites bases** (quelques milliers de documents) : elles vivent presque entièrement dans le delta, avec le même code. Il n'y a pas de second moteur.
- **Documents à propriétés libres** : ils restent des documents JSON sans schéma. Leurs champs indexés à la demande (`ensureIndex`) deviennent des colonnes extraites du segment.

## 3. Encodage en colonnes

- **Dictionnaire d'identifiants** : chaque identifiant (numéro, IMEI, cellule, e-mail…), une fois normalisé, reçoit un entier dense `0..n`.
  - Le dictionnaire est global à la base et ne fait que grandir.
  - Il est stocké en automate FST, qui permet la recherche exacte et par préfixe.
  - Tout le reste du moteur ne manipule que ces entiers.
- **Encodages légers** :
  - delta et bitpacking pour les horodatages (triés dans chaque partition) ;
  - dictionnaire pour les types et les catégories ;
  - frame-of-reference pour les durées et les mesures.
  - Une compression générique (lz4, zstd) n'est ajoutée que si la mesure la justifie.
- **Ordre de grandeur** : environ 10 octets par appel, soit 50 à 100 Mo pour 5 M d'appels, avec les deux ordres de tri. **C'est une estimation, à mesurer** (§9).
- **Texte** : stocké à part, en blocs compressés, et lu seulement à la matérialisation.

## 4. Modèle relationnel-vectoriel

### 4.1 Couche exacte : les requêtes comme algèbre linéaire creuse

C'est le modèle de GraphBLAS, celui de FalkorDB (ex-RedisGraph).

**Objets**
- **Matrice d'adjacence `A`** : une par type de relation et par partition de temps. Elle est creuse, stockée en CSR (lignes = sources, pour les arêtes sortantes) et en CSC (colonnes = destinations, pour les arêtes entrantes).
  - Un nœud correspond à une plage contiguë, et la fenêtre de temps à une recherche dichotomique dans cette plage.
  - Les valeurs portent un compte, une durée ou un id d'arête.
- **Tenseur (source, destination, t)** : c'est l'ensemble des tranches `A_t`. Une fenêtre de temps est la somme des tranches qu'elle couvre, plus un masque exact sur les tranches de bord.
- **Matrice de présence `P`** : entités × cellules espace-temps (cellule H3 × créneau), construite à l'import à partir des positions. L'espace et le temps entrent ainsi dans la même algèbre que le graphe.
- **Vecteurs** : creux (bitmap Roaring, liste triée de u32) ou denses (bitset, f32), au choix selon la densité.
- **Semi-anneaux** :
  - booléen pour l'atteignabilité ;
  - (+, ×) pour compter et pondérer ;
  - (min, +) pour les chemins pondérés ;
  - (max, min) pour les goulets d'étranglement.
- **Masques** : déjà-visités, famille d'entités (bitmap), fenêtre de temps.

**Les requêtes de référence, réécrites**

`eₐ` désigne le vecteur unitaire de l'entité A, et `∘` le produit terme à terme.

| # | Requête | Expression |
|---|---|---|
| Q1 | Voisins communs | `A·eₐ ∘ A·e_b` |
| Q2 | Voisins à k sauts dans une fenêtre | `xₖ₊₁ = A_w·xₖ ∧ ¬visités` |
| Q3 | Plus court chemin | parcours bidirectionnel à direction optimisée (ci-dessous) |
| Q4 | Co-présence | `(P·Pᵀ)·eₐ`, restreint au créneau, `∘ A·e_b` |
| Q5 | Zone et créneau | sélection de colonnes de `P` |
| Q6 | Histogramme d'activité | une ligne de la matrice entités × créneaux |
| Q8 | Fenêtre 2D d'un canvas | R-tree, hors algèbre (§5) |
| — | Centralité de degré, PageRank, triangles | `A·1`, itérations de puissance, `(A·A) ∘ A` |

- **Q3, parcours à direction optimisée** (Beamer, Asanović et Patterson, 2012).
  - Tant que le front est petit, on **pousse** depuis le front. Quand il devient dense, on **tire** : on parcourt les non-visités et l'on s'arrête dès qu'un de leurs voisins est dans le front.
  - On mène le parcours des deux côtés, en avançant chaque fois celui dont le front est le plus petit.
  - C'est la réponse classique aux nœuds très connectés, qui expliquent les 2 à 11 s de Q3 en P0.
- **Planificateur = optimiseur d'expressions matricielles** :
  - il ordonne les masques en appliquant d'abord le plus sélectif. Leur sélectivité est connue exactement, grâce aux statistiques des segments ;
  - il choisit entre pousser et tirer ;
  - il ne matérialise jamais de produit intermédiaire : `P·Pᵀ` n'est jamais construite en entier.
- **Noyaux** : SpMV et SpMSpV sur CSR u32, masques en bitset, en SIMD 128.
  - SuiteSparse:GraphBLAS est écrit en C et trop lourd pour le navigateur. On écrit les quelques noyaux nécessaires, au plus près des besoins.
  - La crate `sprs` est à évaluer, comme base ou comme référence.

### 4.2 Couche découverte : des plongements dérivés des mêmes matrices

- **Plongements structurels sans apprentissage** : FastRP (Chen et al., 2019), c'est-à-dire des projections aléatoires itérées, `E = Σ αₖ·(D⁻¹A)ᵏ·R`.
  - Le calcul ne fait que des produits de matrices creuses par des matrices denses.
  - Il est déterministe (avec une graine fixe), rapide, sans modèle et sans GPU.
  - node2vec (marches aléatoires et apprentissage) n'est envisagé que si FastRP ne suffit pas.
- **Plusieurs espaces par entité**, tous calculés par le noyau :

  | Espace | Construction | Ce qu'il rapproche |
  |---|---|---|
  | *structure* | FastRP sur `A` | mêmes contacts, mêmes intermédiaires |
  | *présence* | FastRP sur `P·Pᵀ` | mêmes lieux aux mêmes heures |
  | *rythme* | profil normalisé sur les 168 heures de la semaine | mêmes habitudes horaires |
  | *texte* | `EmbeddingProvider` injecté par l'hôte (DESIGN §5) | mêmes sujets |

- **Plongements par période** : ils permettent de suivre une dérive. Un identifiant qui en remplace un autre (changement de téléphone, nouveau compte) se voit comme **un nouveau vecteur proche de l'ancien** : c'est la résolution d'identité.
- **Plongements de relations** : une arête est représentée par `f(e_source, e_destination, profil de la paire)`. On peut ainsi chercher « les relations qui ressemblent à celle-ci », par exemple un même motif d'intermédiaire.
- **Stockage et recherche** :
  - les vecteurs sont des colonnes de segment, quantifiés en int8 ou en binaire, et chiffrés comme le reste ;
  - à 200 k entités, un **parcours exhaustif en SIMD** suffit : 200 k × 256 dimensions en int8 font 51 Mo, ou 6,4 Mo en binaire (estimation). On n'utilise pas de HNSW à cette échelle ; on le reconsidère au-delà de quelques millions d'entités ;
  - le parcours est toujours **préfiltré par les masques exacts** (graphe, temps, famille d'entités).
- **Mise à jour** : les plongements sont recalculés à l'import et à la compaction, pas à chaque retouche. Les vecteurs d'une entité modifiée dans le delta sont marqués « périmés » jusqu'à la compaction suivante.

### 4.3 Nouvelles requêtes de référence (proposées)

La vérité de terrain injectée par le générateur (DESIGN §6) couvre déjà ces trois cas. Les seuils sont à fixer après une première mesure.

| # | Requête | Critère de justesse |
|---|---|---|
| Q9 | Qui se comporte comme X | Les 8 membres du réseau caché, qui ne s'appellent jamais directement, ressortent mutuellement dans les k premiers, en espaces *présence* et *structure* |
| Q10 | Résolution d'identité | Le nouveau numéro du membre qui change de téléphone le 2025-07-14 est dans les 5 premiers voisins de l'ancien, en espace *structure*, sur la période qui suit |
| Q11 | Liens probables | Le numéro-relais et les paires du réseau ressortent avant le bruit |

Elles ne seront reprises dans le DESIGN (§2) qu'une fois validées.

### 4.4 Statistiques et motifs

Les segments sont immuables : leurs statistiques sont donc **exactes**, et elles sont calculées une seule fois, à la construction. Pour la base entière, on fusionne celles des segments, puis on ajoute celles du delta. On peut ainsi profiler les données et faire ressortir des motifs rapidement, sans parcourir toute la base à chaque question.

**Les propriétés sont aussi des relations**
- Chaque paire (propriété, valeur) d'un document libre reçoit un id dans un dictionnaire, comme les identifiants.
- Les valeurs numériques et les dates sont rangées par classes.
- La table d'incidence **entités × (propriété = valeur)** est alors une matrice creuse `V` de plus, dans la même algèbre :
  - `V·Vᵀ` donne « partage les mêmes valeurs » ;
  - `Vᵀ·A·V` donne « les valeurs qui se parlent », par exemple des appels entre deux types de ligne ;
  - `V` devient un espace de plongement supplémentaire.
- Le principe « sans schéma imposé » est respecté : aucune propriété n'est déclarée à l'avance, `V` se construit à partir de ce qui est présent.

**Statistiques maintenues par segment, puis fusionnées**

| Statistique | Structure | Exemples |
|---|---|---|
| Comptes, sommes, min/max par propriété, par entité et par créneau | exacts, dans les métadonnées du segment | volume d'appels par jour, durée totale par paire |
| Distribution d'une propriété numérique | histogramme exact par segment ; t-digest une fois fusionné | quantiles des durées, durée inhabituelle |
| Cardinalités | exactes par segment ; HyperLogLog une fois fusionné | nombre de correspondants distincts par semaine |
| Valeurs les plus fréquentes | exactes par segment ; count-min sketch une fois fusionné | cellules, correspondants, valeurs dominantes |
| Cooccurrences de valeurs | `Vᵀ·V`, gardé creux et seuillé | paires de valeurs qui vont ensemble plus que le hasard (lift) |
| Profils temporels | séries par entité et par paire (heure, jour, semaine) | rythme, régularité |

**Motifs : détecteurs en lecture seule, chacun avec un score et ses preuves**

| Motif | Calcul | Vérité de terrain du générateur |
|---|---|---|
| **Périodicité** (« chaque jeudi soir ») | autocorrélation ou FFT sur la série de co-présence ou d'activité d'un groupe | les 48 rendez-vous du jeudi, entre 21 h 15 et 23 h 10 |
| **Intermédiaire** (A et B ne se parlent jamais directement, mais tous deux parlent à R) | `(A·A) ∘ ¬A`, pondéré par le nombre d'intermédiaires partagés | le numéro-relais |
| **Relais temporel** (A appelle R, puis R appelle B dans un délai Δt) | motifs temporels (Paranjape, Benson et Leskovec, 2017), parcourus sur le CSR trié par t | le numéro-relais |
| **Rupture** (changement brusque de rythme, de degré ou de lieux) | écart au profil de l'entité elle-même (score z), détection de salves (Kleinberg) | le changement de téléphone du 2025-07-14 |
| **Relève d'identité** (un identifiant s'arrête, un autre démarre avec les mêmes contacts) | rupture, puis `similar` en espace *structure* (Q10) | le changement de téléphone |
| **Valeurs anormales** (une valeur rare pour cette entité, ou une association improbable) | distribution par entité contre distribution globale, lift des cooccurrences | à injecter dans le générateur |
| **Groupes cohérents** (des entités qui se ressemblent sur plusieurs espaces à la fois) | intersection des k plus proches voisins en *structure*, *présence* et *rythme* | le réseau caché de 8 personnes |

**Règles**
- **Chaque détection renvoie ses preuves** : les événements, les créneaux et les paires qui la fondent, sous forme d'ids paginés. Un motif sans preuve consultable n'est pas exposé. Pour un analyste, un score seul ne vaut rien.
- **Lecture seule** : un détecteur ne crée, ne modifie et n'étiquette rien. C'est l'hôte qui décide de présenter les résultats, et comment.
- **Borné** : chaque détecteur prend une fenêtre, un masque et une limite. Il commence par les statistiques des segments pour élaguer, et ne lit les événements que pour fournir les preuves.
- **Les seuils sont des paramètres**, pas des constantes cachées. Chaque résultat renvoie aussi son score brut, pour que l'hôte puisse trier ou filtrer.

**API envisagée**, en lecture seule :
- `profile(collection, path, { window })` : distribution, cardinalité, valeurs fréquentes ;
- `stats(query, { by, bucket })` : agrégats sur le résultat d'une requête ;
- `patterns({ kind, within, window, limit })` : détections, chacune avec `score` et `evidence`.

**Requêtes de référence proposées** (à fixer après une première mesure) :
- **Q12 périodicité** : le rendez-vous hebdomadaire du réseau caché est le premier motif périodique du groupe, avec le bon jour et le bon créneau ;
- **Q13 relais** : le numéro-relais est le premier intermédiaire des membres du réseau, et ses relais temporels sont retrouvés ;
- **Q14 rupture** : la date du changement de téléphone est retrouvée à un jour près.

## 5. Index statiques et exécution

Les index se construisent une fois par segment, à l'import ou à la compaction. Comme un segment ne change plus, ils peuvent être compacts et sans place réservée pour des insertions.

| Besoin | Structure |
|---|---|
| Voisinage | CSR et CSC de `A` (§4.1) |
| Temps | partitions, et « zone maps » (min/max par bloc) pour sauter les blocs |
| Espace | `P` pour la co-présence ; R-tree statique (Hilbert empaqueté, de type Flatbush) par segment pour les fenêtres et les polygones ; R-tree dynamique en mémoire pour les coordonnées modifiables d'un canvas |
| Ensembles | bitmaps Roaring : front, visités, candidats, appartenance |
| Agrégats | cumuls précalculés par (entité, heure), pyramides multi-résolution pour une frise ou une carte (niveau de détail), HyperLogLog pour les comptages distincts |
| Texte | index inversé par segment (dictionnaire de termes, postings en Roaring ou varint), BM25, fusion entre segments |
| Vecteurs | colonnes quantifiées, parcours exhaustif préfiltré (§4.2) |

**Exécution**
- Traitement par lots de colonnes, et matérialisation tardive : on filtre d'abord sur les colonnes des index, puis on lit le reste.
- **Statistiques exactes** dans les métadonnées de chaque segment (comptes par partition, degrés) : le planificateur n'a rien à estimer.
- Le degré des nœuds très connectés est connu à la construction, ce qui permet de les plafonner ou de les traiter à part.
- **Parallélisme par partition** :
  - plusieurs Workers, chacun avec sa propre instance WASM et ses propres fichiers ; une requête est répartie entre eux, puis leurs résultats sont regroupés ;
  - les échanges passent par des Transferables, sans `SharedArrayBuffer`. Ce dernier exige l'isolation cross-origin (COOP/COEP), qui gênerait les applications hôtes chargeant des ressources externes (tuiles de carte, par exemple).

## 6. Chiffrement natif

Le chiffrement est une **propriété du format**, réalisée dans le noyau : **aucun octet n'est écrit en clair sur OPFS**. Cela vaut pour les segments, les index, le dictionnaire, les statistiques, les plongements, le journal, le manifeste, ainsi que les fichiers temporaires de tri et de compaction.

**Delta** : avec l'option D1 (§2), le delta est chiffré par SQLite3MultipleCiphers, avec une sous-clé dérivée de la clé de données. Le reste de cette section s'applique aux segments, au manifeste et, en option D2, au journal.

**Décision (2026-11-07) : AES-256-GCM via WebCrypto** (DESIGN, décisions 4 et 7). Sous cache borné, XChaCha20 en Rust/WASM coûte 2 à 4 fois plus qu'AES-GCM (§9.6), et l'exécution asynchrone de WebCrypto ne gêne pas, puisque le chargement des blocs est déjà asynchrone. Le texte ci-dessous décrit le choix initial, conservé pour mémoire.

*Choix initial* — **Primitive : XChaCha20-Poly1305**, dans le noyau Rust (crate `chacha20poly1305` de RustCrypto).
- Le chiffrement est logiciel, à temps constant et synchrone : il s'insère dans la boucle d'E/S du noyau sans allers-retours asynchrones vers WebCrypto.
- Le nonce de 192 bits est tiré au hasard à chaque bloc, sans risque de collision ni compteur à tenir.
- AES-GCM via WebCrypto reste l'option de repli, si un banc (§9) le montre nettement plus rapide.

**Hiérarchie de clés**
- L'hôte fournit une **clé maîtresse brute** de 32 octets. NeuroneDB ne dérive jamais de clé à partir d'un mot de passe : c'est le principe du DESIGN, qu'on conserve.
- Le moteur tire une **clé de données aléatoire** propre à la base. Elle est enveloppée par la clé maîtresse et stockée dans l'en-tête.
- `rekey(newKey)` se fait en temps constant : on réenveloppe la clé de données, sans réécrire les données.
- Des sous-clés par fichier sont dérivées de la clé de données, à partir de l'id du fichier (HKDF-SHA256 ou `derive_key` de BLAKE3).

**Unité chiffrée**
- Un bloc de colonne, de 64 Ko à 1 Mo, est compressé puis chiffré. Pour le journal, l'unité est la trame.
- Les **données associées** de l'AEAD sont l'id de la base, l'id du fichier, l'index du bloc et la version du format. Un bloc déplacé, échangé entre fichiers ou réordonné est donc rejeté.

**Erreurs et limites**
- **Mauvaise clé** : l'en-tête contient un témoin chiffré. Une erreur typée `WrongKey` est levée à l'ouverture, avant toute lecture de données.
- **Fuites de métadonnées**, à documenter et à limiter :
  - les noms de fichiers sont opaques (ids aléatoires, jamais une période en clair) ;
  - les tailles de fichiers peuvent être arrondies par paliers, en option, parce que la taille d'une partition mensuelle trahit le volume d'activité ;
  - le nombre de segments reste visible.
- **Retour arrière complet** : restaurer une ancienne copie entière de la base n'est pas détectable sans un compteur stocké ailleurs. L'hôte peut fournir ce compteur par un hook optionnel ; sinon, c'est une limite documentée. *Réponse (2026-11-27, choix de l'utilisateur) : limite documentée, pas de hook (DESIGN §10).*
- **En mémoire** : les blocs déchiffrés ne vivent que dans le cache de pages du noyau, et les clés sont effacées (`zeroize`) à `close()`.

**Sans clé**
- Le chiffrement reste optionnel pour l'hôte. Le même format est alors écrit avec un chiffre nul, mais des sommes de contrôle par bloc (xxh3) détectent toujours la corruption.
- Le chiffrement se choisit à la création de la base. Pour chiffrer une base en clair, on la réécrit par compaction vers une nouvelle base.

**Ce qu'on y gagne**
- Avec un chiffrement par champ au-dessus d'IndexedDB, les champs indexés restent en clair. Ici, **tous les index sont chiffrés**.
- Les colonnes sont compressées : le volume à chiffrer est bien moindre qu'en chiffrant des pages SQLite.
- Le critère du DESIGN (surcoût inférieur à 30 %) reste à mesurer.

**Tests obligatoires**
- Fuzzing du déchiffrement et du décodage (`cargo-fuzz`).
- Cas de corruption : bit modifié, bloc déplacé, bloc échangé entre fichiers, journal tronqué, mauvaise clé, `rekey` interrompu.

**Export** : l'export en flux rend des données en clair à l'hôte. C'est l'hôte qui décide de les rechiffrer dans ses propres archives.

## 7. Le noyau Rust/WASM (`neuronedb-core`)

**Décision (2026-11-07)** : la v0 est écrite en **TypeScript** (DESIGN, décision 7). Tous les bancs ont été mesurés en TypeScript, et le chiffre retenu, AES-GCM, ne demande pas de module Rust. Ce noyau reste la piste prioritaire si un besoin est mesuré (banc 2 du §9). Le reste de cette section décrit la piste.

Avec un stockage en segments, Rust n'est plus réservé à quelques modules isolés (DESIGN §5, « Langage ») : il devient le **noyau de calcul**, et TypeScript reste l'enveloppe.

| Rust → WASM | TypeScript |
|---|---|
| Construction des segments : tri radix, encodages, CSR et CSC, `P`, R-tree statique, postings | API publique, client RPC, `subscribe` |
| Chiffrement et déchiffrement, enveloppe de clé, dérivation des sous-clés | Orchestration des Workers, répartition par partition |
| Journal du delta en option D2 (§2) : trames, rejeu, validation groupée | E/S OPFS : `SyncAccessHandle` lit et écrit **directement dans la mémoire WASM** (`new Uint8Array(memory.buffer, ptr, len)`), sans copie |
| Décodage des colonnes en SIMD 128, cache de pages | Écriture du manifeste, dont le noyau fixe le contenu |
| Algèbre creuse : SpMV et SpMSpV, semi-anneaux, masques, parcours à direction optimisée, opérations Roaring | Fusion avec la surcouche d'édition de l'hôte |
| Plongements FastRP, profils de rythme, quantification, parcours exhaustif en SIMD (Hamming ou produit scalaire int8) | Appel de l'`EmbeddingProvider` pour le texte |
| Dictionnaire FST | Normalisation des identifiants (fonctions exportées) |

**Ce qu'on y gagne**
- **Capacité** :
  - aucun objet JS ni aucune chaîne dans les calculs. Un bitmap sur 200 k nœuds tient en 25 Ko, alors qu'un `Set<string>` de 100 k identifiants pèse plusieurs Mo ;
  - le CSR de 5 M d'appels (10 M d'entrées de 8 octets) fait environ 80 Mo (estimation).
- **Au-delà de 4 Go** (limite de wasm32), sans attendre Memory64, qui n'est pas disponible partout :
  - une instance WASM par Worker et par groupe de partitions, chacune avec son propre espace d'adressage ;
  - au-delà de quelques dizaines de millions d'événements, le CSR est lu par plages depuis OPFS, à travers le cache de pages, au lieu d'être chargé entièrement.
- **Performance** : boucles serrées, SIMD, disposition mémoire maîtrisée et aucune pause du ramasse-miettes. Le gain face à du TypeScript sur des TypedArrays reste **inconnu** et doit être mesuré en A/B (§9). En P0, SQLite WASM était de 2 à 4 fois plus lent sous Firefox que sous Chromium : on mesure donc sur les deux.
- **Fiabilité** : le noyau se teste en natif, avec `cargo test`, des tests par propriétés (proptest) et du fuzzing (`cargo-fuzz`), sur l'encodage, le chiffrement, le journal et le manifeste.

**Contraintes**
- **Aucune chaîne dans les appels fréquents.** On passe des entiers et des tampons, par lots (un front entier, pas un nœud à la fois). Les chaînes ne franchissent la frontière qu'aux bords, au passage par le dictionnaire.
- **Pas de threads WASM** (rayon, wasm-bindgen-rayon) : ils exigent `SharedArrayBuffer`, donc COOP/COEP.
- **ABI minimale** : des fonctions `extern "C"` sur la mémoire linéaire, ou `wasm-bindgen` réduit au strict nécessaire.
- **Livraison** : le `.wasm` est construit en amont et livré dans le paquet npm, si bien que **l'hôte n'a besoin d'aucune chaîne Rust**. Il est chargé à `open()`, comme le prévoit le DESIGN. Taille visée : moins de 1 Mo après `wasm-opt`, à mesurer.
- **Crates candidates**, à vérifier en `wasm32-unknown-unknown` :
  - `chacha20poly1305`, `hkdf` et `sha2` (ou `blake3`), `zeroize` ;
  - `roaring`, `fst`, `xxhash-rust` ;
  - `static_aabb2d_index`, `h3o`, `sprs` ;
  - `lz4_flex` ou `ruzstd`, si une compression est retenue.
  - `tantivy` semble inadapté (threads, mmap) : on écrit des postings simples.
- **Coût** : deux langages, un débogage plus difficile dans le navigateur, une CI qui construit le `.wasm`. Ce coût est accepté parce que le noyau concentre la valeur du moteur (format, chiffrement, index, algèbre) et qu'il est réutilisable hors du navigateur (outil d'import en ligne de commande, tests natifs).

## 8. Options comparées

| Option | Description | Chiffrement natif | Verdict |
|---|---|---|---|
| A′ | v0 du DESIGN, mais avec **SQLite3MultipleCiphers partout** à la place du build officiel, plus un CSR en mémoire | Oui, celui de SQLite3MC, sur toute la base | Concurrente directe de B : durabilité éprouvée, un seul format. Écartée **sur les mesures P0** (164 ms pour Q2, 1,5 Go, import en masse obligatoire), pas sur le chiffrement. Reste la référence de banc chiffrée |
| **B** | **Segments en colonnes, journal maison et noyau Rust/WASM qui chiffre tout** (cette note) | **Oui, par construction** | **Recommandée** |
| B/D1 | B, avec un delta dans **SQLite3MultipleCiphers** (§2) | Oui : chiffrement natif de SQLite3MC, avec une sous-clé dérivée de la clé de données | **Hypothèse de départ pour le delta**, sous réserve des vérifications du §2 |
| B/D2 | B, avec un delta dans un **journal maison** (§2) | Oui, celui du noyau | Repli si D1 ne passe pas |
| C | B, avec un delta dans le build officiel de SQLite | Non : le build officiel ne chiffre pas | Écartée |
| D | DuckDB-WASM comme stockage | Non confirmé : la persistance OPFS est documentée, mais le chiffrement ne l'est qu'en natif (depuis la 1.4) | Référence de banc ; ce serait un moteur tiers au cœur, contraire à la leçon tirée de Kùzu (DESIGN §3) |

- B fait entrer dans la v0 ce que le DESIGN réservait à la P5 (« noyau maison »). On l'assume, pour trois raisons :
  - les mesures P0 remplissent déjà la condition posée pour la P5 : SQLite est le facteur limitant sur le graphe, le volume et l'import ;
  - l'immutabilité retire l'essentiel du risque de durabilité, qui faisait de la P5 un chantier long ;
  - **le chiffrement ne départage pas A′ et B** : SQLite3MultipleCiphers chiffre nativement toute une base SQLite. Ce qui confine SQLite au delta (D1), ce sont les performances mesurées en P0 sur le volume (graphe, taille, import). C'est là que les segments, l'algèbre creuse et le noyau doivent faire la différence, et le banc 1 du §9 doit le montrer.
- L'API publique ne change pas. Les ajouts sont `rekey(newKey)`, l'espace `space` de `similar` et `likelyLinks({ within, k })`, ce dernier en lecture seule.

## 9. Validation à peu de frais

Avant tout code de production, des bancs dans `bench/`, sur le jeu de données et la vérité de terrain existants :

1. **Moteur « segments »** dans `bench/engines/`. Il implémente l'interface `Engine` existante (`bench/engines/types.ts` : `expand`, `positionsInBox`, `histogram`, `messagesMatching`…) et il est comparé avec les mêmes `bench/queries.ts`. On mesure la taille sur disque, l'import, Q1 à Q8 et la mémoire du Worker. **La référence SQLite à battre est A′, chiffrée** avec SQLite3MultipleCiphers et la même clé, pour comparer à armes égales, chiffrement compris.
2. **A/B entre TypeScript et Rust sur le noyau du graphe** : même CSR, même algorithme, sur Chromium et Firefox.
3. **Algèbre** : Q3 à direction optimisée contre le parcours en largeur de `queries.ts`, sur les mêmes cas. Il est mesuré à part, pour garder la comparaison entre moteurs équitable.
4. **Chiffrement** :
   - débit de XChaCha20-Poly1305 en Rust/WASM contre AES-GCM via WebCrypto, par blocs de 64 Ko à 1 Mo ;
   - surcoût de bout en bout sur l'import et sur Q2, comparé à la même base sans clé.
5. **Plongements** : Q9 à Q11 (§4.3), mesurés en précision dans les k premiers ; durée du calcul FastRP sur le jeu large, et mémoire.
6. **Delta** : D1 (SQLite3MultipleCiphers) contre D2 (journal maison).
   - Mesures : écriture de 20 000 documents, 500 retouches, réouverture.
   - Tests de crash : fermeture pendant une transaction, quota atteint, mauvaise clé.
   - Contrôles propres à D1 : taille du module WASM, fonctionnement sur `opfs-sahpool` dans Chromium et Firefox.
7. **Statistiques et motifs** (§4.4) : Q12 à Q14 retrouvés ; coût de construction des statistiques à l'import (surcoût par rapport à l'import seul) ; durée d'un détecteur sur le jeu large.

**Critères de passage**
- Option B : un écart net sur Q2 sur l'année, sur la taille et sur l'import, avec un surcoût de chiffrement inférieur à 30 %. Sinon, on revient à l'option A.
- Couche découverte : Q9 à Q11 trouvés. Sinon, elle reste en recherche, sans bloquer la couche exacte.
- Delta : D1 si les tests de crash passent et que son module WASM reste acceptable ; sinon D2.
- *Décision (2026-11-07)* : le critère de l'option B reste le surcoût de chiffrement relatif inférieur à 30 %. **À défaut, on juge en absolu** : l'option B chiffrée contre l'option A′ chiffrée, au même budget de mémoire. Application au §9.5.
- Statistiques et motifs : Q12 à Q14 retrouvés, avec un surcoût d'import modéré (seuil à fixer).

### 9.1 Banc 1 : premiers résultats (2026-11-07, Chromium 156 et Firefox 157)

Branche `feat/segments-graphe`, non commitée. Jeu large : 5 M d'appels. Fichiers `bench/results/2026-11-06-large-{segments,sqlite-csr}-*.json` (la date du nom de fichier est en UTC).

**Ce qui a été construit**
- Noyau `src/indexes/adjacency/` : CSR temporel symétrique (secondes u32 + millisecondes u16, 10 octets par entrée) et parcours à direction optimisée (Beamer), avec un plus court chemin bidirectionnel. Il est vérifié par `tests/unit/adjacency.test.ts` contre des implémentations naïves.
- Moteur `segments` : uniquement les appels. Le CSR est écrit dans OPFS puis relu.
- Variante `sqlite-csr` (A′) : SQLite en import en masse, avec le même graphe reconstruit en mémoire depuis SQLite à chaque ouverture.
- `Engine` est scindé en `GraphEngine` et `GraphKernel`. La suite « graph » ne lance que Q1 à Q3. La variante `[noyau]` mesure les parcours natifs.
- Nouveau pire cas : Q2 à 2 sauts depuis un numéro de service.

**Résultats, Chromium 156, p95**

| Mesure | SQLite, algorithme commun | sqlite-csr, noyau | segments, noyau |
|---|---|---|---|
| Q2, 2 sauts sur l'année (seuil : 100 ms) | 83 ms | 1,6 ms | 1,4 ms |
| Q2, 2 sauts depuis un numéro de service | 1 217 ms | 11,8 ms | 11,9 ms |
| Q3, plus court chemin | 2 632 ms | 1,3 ms | 1,0 ms |
| Ouverture, jusqu'au graphe prêt | — | 10,3 à 11,4 s (reconstruction depuis SQLite) | 78 ms (relecture des fichiers) |
| Import des appels | 71 s, plus 53 s d'index (toute la base) | idem | 7 s, plus une construction de 0,3 s |
| Sur disque | 1 444 Mo (toute la base) | idem | 98 Mo (graphe des appels seulement) |
| Graphe en mémoire | — | 102 Mo | 101 Mo |

Le dernier passage (Chromium puis Firefox, 2026-11-07 vers 00:40) a réécrit les fichiers Chromium. On y lit 1 543 Mo sur disque pour SQLite, et 3,8 s pour l'écriture du graphe de `segments` après l'import. L'ouverture de `segments` à 78 ms ne figure dans aucun des fichiers actuels ; elle ne couvrait que le graphe. Elle est remesurée au §9.2, avec le segment complet et la première lecture par id.

**Résultats, Firefox 157, p95**

| Mesure | SQLite, algorithme commun | sqlite-csr, noyau | segments, noyau |
|---|---|---|---|
| Q2, 2 sauts sur l'année (seuil : 100 ms) | 315 ms | 5 ms | 3 ms |
| Q2, 2 sauts depuis un numéro de service | 4 747 ms | 28 ms | 23 ms |
| Q3, plus court chemin | 8 966 ms | 1 ms | 1 ms |
| Ouverture, jusqu'au graphe prêt | — | 15,3 à 15,9 s (reconstruction depuis SQLite) | non mesuré |
| Import des appels | 52 s, plus 81 s d'index (toute la base) | idem | 7,6 s, plus 0,6 s de construction et d'écriture |
| Sur disque | 1 444 Mo (toute la base) | idem | 100 Mo (graphe des appels seulement) |
| Graphe en mémoire | — | non mesuré | non mesuré |

- Sous Firefox, **SQLite seul ne tient pas le seuil** : 315 ms sur l'année, avec l'algorithme commun. Les deux noyaux le tiennent toujours, avec la même marge que sous Chromium.
- Avec l'algorithme commun, `segments` reste rapide (Q3 : 42 ms contre 9 s pour SQLite). L'écart vient de l'accès aux voisins, pas seulement du parcours.
- Mêmes empreintes pour les deux moteurs.

- **Justesse** : mêmes empreintes que SQLite, cas par cas (small et large), et tous les contrôles de la vérité de terrain passent.
- **Lecture** :
  - le seuil est atteint avec une marge de deux ordres de grandeur, mais **c'est le graphe en mémoire qui l'atteint, quel que soit le stockage** : sqlite-csr et segments partagent le même noyau ;
  - ce banc ne départage donc pas A′ et B. Leur seule différence mesurée ici est l'ouverture (×130) et l'import des appels. Persister le CSR à côté de SQLite effacerait l'écart d'ouverture, et ferait d'A′ un hybride.
- **Limites** :
  - les 98 Mo ne couvrent que le graphe, et ne sont pas comparables aux 1 444 Mo de la base complète ;
  - rien n'est chiffré, ni d'un côté ni de l'autre ;
  - l'écriture du graphe sur disque a varié de 0,1 à 3,4 s selon le passage ;
  - sous Firefox, `performance.now()` est arrondi à la milliseconde.

### 9.2 Banc 1, deuxième étape : la base complète en colonnes (2026-11-07, Chromium 156 et Firefox 157)

Fichiers `bench/results/2026-11-07-large-{segments,sqlite-csr}-{chromium,firefox}.json`. Les fichiers de `segments` ont depuis été réécrits par le passage du §9.3 (même moteur, en clair) : les chiffres de `segments` ci-dessous viennent du premier passage. Pour Firefox, ce premier passage est conservé sous `2026-11-07-large-segments-firefox-etape-colonnes.json` (et la comparaison sous `…-firefox-comparaison-etape-colonnes.json`) ; pour Chromium, il est perdu. Les fichiers de comparaison sont à `mismatches: []` (small et large, deux navigateurs) : **Q1 à Q8 donnent les mêmes empreintes que SQLite**, et tous les contrôles de la vérité de terrain passent.

**Ce qui a été construit**
- `segments` importe désormais les trois collections : un segment unique, immuable, écrit dans OPFS après l'import puis relu.
  - Colonnes : dictionnaire des numéros commun aux trois collections, dictionnaires des cellules et des IMEI, entiers au plus juste, coordonnées en point fixe à 6 décimales (vérifié valeur par valeur, repli en flottant 64 bits), horodatages en secondes + millisecondes (`src/storage/columns.ts`).
  - Index statiques : CSR temporel (graphe, et histogramme de Q6) ; positions triées selon une courbe de Hilbert, en blocs de 128 avec rectangle englobant exact, sur un seul niveau (`src/indexes/spatial/hilbert.ts`) ; index (numéro, temps) des positions (`src/indexes/temporal/grouped.ts`) ; index inversé des messages, avec la tokenisation de FTS5 (`src/indexes/fulltext/inverted.ts`). Tests contre des implémentations naïves : `tests/unit/segment-structures.test.ts`.
  - Matérialisation tardive : les colonnes des appels restent sur disque et sont lues à la demande ; le texte, le destinataire, l'application, la précision et la cellule ne sont jamais chargés.
- Contrat : `QueryEngine` (Q1 à Q8, lecture par id) est séparé d'`Engine` (écritures après l'import). La suite `read` remplace les opérations courantes par la seule mesure « ouverture + première lecture par id », vérifiée champ par champ.

**Résultats, jeu large, p95**

| Mesure | sqlite-csr, Chromium | segments, Chromium | sqlite-csr, Firefox | segments, Firefox |
|---|---|---|---|---|
| Sur disque, identifiants en texte (**chiffre à comparer**) | 1 520 Mo | **492 Mo** | 1 520 Mo | **492 Mo** |
| Sur disque, identifiants implicites (propre au jeu simulé) | — | 362 Mo | — | 362 Mo |
| Import des trois collections, index compris | 148 s | 30 s, dont 11,7 s d'écriture | 172 s | 23 s, dont 1,3 s d'écriture |
| Ouverture + première lecture par id | 10,2 à 10,5 s | 0,21 à 0,33 s | 16,0 à 17,7 s | 0,29 à 0,42 s |
| Chargé en mémoire à l'ouverture | graphe : 102 Mo, plus le cache SQLite | au moins 202 Mo | idem | au moins 202 Mo |
| Q4, co-présence | 1,1 ms | 1,0 ms | 2 ms | 2 ms |
| Q5, hexagone, 2 h 30 | 0,5 ms | 1,1 ms | 1 ms | 2 ms |
| Q6, histogramme | 0,3 ms | < 0,1 ms | 1 ms | < 1 ms |
| Q7, plein texte, voisins à 2 sauts | 63 ms | 2,3 ms | 225 ms | 4 ms |
| Q8, rectangle de 2 km, toute la période | 205 ms | 9,2 ms | 472 ms | 9 ms |
| Q8, 1 000 premiers résultats | 6,0 ms | 0,4 ms | 18 ms | 1 ms |
| Q2, 2 sauts sur l'année, noyau | 1,6 ms | 2,2 ms | 4 ms | 4 ms |
| Q2 depuis un numéro de service, noyau | 9,1 ms | 21,8 ms | 25 ms | 26 ms |
| Q3, plus court chemin, noyau | 1,0 ms | 1,1 ms | 1 ms | 1 ms |

Pour sqlite-csr, « sur disque » est la taille de la base (`page_count × page_size`) : 1 520 Mo dans les deux navigateurs. Pour segments, c'est la somme des fichiers écrits ; le repli en texte ajoute ce qu'occuperaient les identifiants stockés en chaînes, avec leur permutation triée pour la recherche par id (130 Mo, calculés à l'import, non écrits).

**Lecture**
- **Taille : segments est environ trois fois plus petit**, même en comptant les identifiants en texte, comme ils le seraient avec des UUID. Le texte des messages n'est pas compressé (75 Mo pour toute la collection des messages) ; l'en-tête des fichiers et les dictionnaires sont en JSON.
  - Asymétrie : la base SQLite porte aussi des index purement temporels (`calls_ts`, `positions_ts`, `messages_ts`), qui serviraient à `inWindow`. Segments n'en a pas d'équivalent ; les partitions par période en tiendraient lieu. Le ×3 est donc un majorant de l'écart à fonctionnalités égales.
- **Q7 et Q8 départagent maintenant les deux options**, d'un facteur 22 à 56 selon la requête et le navigateur. Q4 à Q6 sont sous les 2 ms des deux côtés.
- **SQLite fait mieux sur Q5** (0,5 contre 1,1 ms sous Chromium) : l'index de Hilbert n'a qu'un niveau, et il parcourt tous les rectangles de blocs.
- **Avec le même noyau, Q2 depuis un numéro de service est plus lent dans segments sous Chromium** : 21,8 ms contre 9,1 ms, alors qu'au §9.1 les deux étaient à 12 ms. Sous Firefox, l'écart disparaît (26 contre 25 ms). Les deux moteurs partagent le même `CsrGraph` ; la différence est que segments charge 200 Mo de plus dans le même Worker. Non expliqué, et pas encore rejoué pour savoir si c'est du bruit.
- **Ouverture : ×30 à ×60**, parce que sqlite-csr reconstruit le graphe depuis SQLite à chaque ouverture. Persister le CSR à côté de SQLite effacerait cet écart, comme noté au §9.1.
- **Import : ×5 à ×7,5.** L'écriture du segment sur OPFS prend 11,7 s sous Chromium contre 1,3 s sous Firefox, pour les mêmes 362 Mo ; elle variait déjà d'un passage à l'autre au §9.1. Non expliqué.
- **Mémoire** : segments charge au moins 202 Mo, dont 96 Mo de graphe et 31 Mo de coordonnées décodées en flottants 64 bits. Ce chiffre compte les tableaux typés et les octets JSON lus, pas les structures JS qui en sont tirées (dictionnaire des numéros : `Map` et 200 000 chaînes). La mémoire du Worker n'est pas mesurée.

**Limites**
- Rien n'est chiffré, ni d'un côté ni de l'autre.
- `segments` n'accepte aucune écriture après l'import : les opérations courantes (écriture de 20 000 documents, retouches, suppressions) relèvent du delta et ne sont pas comparées.
- Un seul segment, sans partition par période ni compaction. Conséquence : l'import garde les trois collections entières en mémoire avant d'écrire le segment, et son pic mémoire n'est pas borné.
- Sous Firefox, `performance.now()` est arrondi à la milliseconde.

### 9.3 Banc 1, troisième étape : le coût du chiffrement (2026-11-07, Chromium 156 et Firefox 157)

Fichiers `bench/results/2026-11-07-large-{sqlite3mc,sqlite3mc-key,segments,segments-aes,segments-xchacha}-{chromium,firefox}.json`. Comparaisons à `mismatches: []` (small et large, deux navigateurs) : **les cinq variantes donnent les mêmes résultats sur Q1 à Q8.**

**Ce qui a été construit**
- **SQLite** (retiré du dépôt le 2026-11-08 avec ses bancs ; résultats gardés dans `bench/results/`) : build officiel SQLite3MultipleCiphers 2.6.1 (SQLite 3.54.0, SIMD128), dans `vendor/sqlite3mc-2.6.1-simd128/` (d'abord `bench/vendor/`, déplacé le 2026-11-07 pour le delta du moteur) avec sa provenance. Sa couche de chiffrement est posée sur `opfs-sahpool` (`sqlite3mc_vfs_create`). Deux variantes A′ (import en masse, cache de 64 Mo, graphe reconstruit en mémoire) avec **le même binaire** : `sqlite3mc` sans clé, et `sqlite3mc-key` en ChaCha20-Poly1305 avec une clé brute (`PRAGMA key = 'raw:…'`, sans dérivation).
- **Segments** : chaque fichier, en-tête compris, est scellé par blocs de 256 Kio (`src/crypto/blocks.ts`). Données associées : version du format, id du fichier, index du bloc, nombre de blocs. L'en-tête sert de témoin de clé. Deux chiffres (`src/crypto/cipher.ts`) :
  - `segments-aes` : AES-256-GCM via WebCrypto, nonce de 96 bits aléatoire ;
  - `segments-xchacha` : XChaCha20-Poly1305 en Rust/WASM (`rust/neuronedb-crypto`, crate `chacha20poly1305` 0.10.1 de RustCrypto, exports bruts, 32 Ko), nonce de 192 bits aléatoire. Vérifié sur le vecteur publié de draft-irtf-cfrg-xchacha (A.3.1).
- **Contrôles automatiques** pour tout moteur chiffré : une clé fausse doit être refusée à l'ouverture, par une erreur typée et avant toute lecture de données ; et tous les fichiers OPFS sont parcourus à la recherche de marqueurs en clair (un numéro, une cellule, un mot de message, `SQLite format 3`, le chemin de la base, la clé `"formatVersion"` de l'en-tête).
- Tests : `tests/unit/crypto-blocks.test.ts` (aller-retour, bit modifié, blocs échangés, fichier renommé ou tronqué, mauvaise clé, pour les deux chiffres) et `npm run test:crypto` côté Rust.

**Contrôles**

| | sqlite3mc-key | segments-aes | segments-xchacha |
|---|---|---|---|
| Clé fausse | refusée (deux navigateurs) | refusée | refusée |
| Marqueurs de données en clair sur le disque | aucun des marqueurs testés | aucun | aucun |
| Métadonnées en clair | le chemin logique `/bench.sqlite3`, à l'octet 0 du fichier du pool SAH | les noms de fichiers (`positions.lat`…) | idem |

C'est une vérification par échantillon, pas une preuve. Sur `large`, seuls un numéro et une cellule ont servi de marqueurs de données : le premier message du jeu (« Tu as vu le match hier ? ») n'a aucun mot assez long pour servir de marqueur. Le texte des messages n'a été contrôlé que sur `small` (« N'oublie », trouvé en clair sans clé, absent avec clé). `SQLite format 3` n'apparaît pas en clair avec une clé. **Le VFS SAH-pool écrit bien en clair le chemin logique de la base** en tête de son fichier : c'est la réponse à la question laissée ouverte au §2.

**Débit du chiffre seul** (Mo/s, 64 Mio par mesure, chiffrement / déchiffrement)

| Bloc | AES-GCM, Chromium | AES-GCM, Firefox | XChaCha WASM, Chromium | XChaCha WASM, Firefox |
|---|---|---|---|---|
| 64 Kio | 1 151 / 1 580 | 865 / 1 600 | 414 / 479 | 416 / 441 |
| 256 Kio | 1 245 / 2 207 | 1 231 / 1 684 | 435 / 482 | 410 / 451 |
| 1 Mio | 882 / 893 | 571 / 914 | 433 / 481 | 366 / 441 |

AES-GCM via WebCrypto est **3 à 4 fois plus rapide** que XChaCha20 en WASM. Le XChaCha de RustCrypto tourne sans SIMD en WASM, alors que le ChaCha20 de SQLite3MC est vectorisé (build SIMD128) : **les deux ChaCha ne sont pas à armes égales.**

**XChaCha compilé avec SIMD128** (2026-11-07, `-C target-feature=+simd128`, fichiers `bench/results/2026-11-07-small-segments-xchacha-{chromium,firefox}-simd128.json`). Ni `chacha20` 0.9.1 (celui de `chacha20poly1305` 0.10.1) ni la dernière version publiée (0.10.2) n'ont de backend vectorisé pour WASM : ils n'en ont que pour x86 (SSE2, AVX2, AVX-512) et ARM (NEON). Avec SIMD128, LLVM vectorise une partie du code scalaire :

| Bloc | Chromium, sans → avec SIMD128 | Firefox, sans → avec SIMD128 |
|---|---|---|
| 64 Kio | 414 / 472 → 459 / 527 | 296 / 360 → 413 / 520 |
| 256 Kio | 401 / 464 → 478 / 562 | 358 / 400 → 492 / 538 |
| 1 Mio | 428 / 472 → 496 / 566 | 364 / 405 → 471 / 520 |

Sous Chromium, le gain est de 10 à 20 %. Sous Firefox, il va de 28 à 44 % par rapport au passage small sans SIMD, mais de 0 à 30 % seulement par rapport au passage large du tableau précédent, plus rapide que le small : le chiffre de Firefox est donc bruité. Sous Node 24, le gain est de 19 % (0,51 → 0,61 Go/s en chiffrement par blocs de 256 Kio). XChaCha reste 2 à 4 fois plus lent qu'AES-GCM. Ce build est désormais celui du dépôt (`rust/neuronedb-crypto/.cargo/config.toml`). Un ChaCha20 vectorisé à la main (4 blocs en parallèle sur des `v128`, comme celui de SQLite3MC) demanderait notre propre cœur de chiffrement, validé par des tests croisés contre RustCrypto. Poly1305 resterait scalaire, ce qui borne le gain : non mesuré.

**Surcoût, par phase** (sans clé → avec clé, même moteur ; requêtes en p95)

| Phase | SQLite3MC, Chromium | SQLite3MC, Firefox | segments AES, Chromium | segments AES, Firefox | segments XChaCha, Chromium | segments XChaCha, Firefox |
|---|---|---|---|---|---|---|
| Import complet, index compris | 147 → 180 s (+22 %) | 152 → 162 s (+7 %) | 17,5 → 26,8 s (+53 %) | 20,7 → 23,5 s (+13 %) | 17,5 → 20,9 s (+19 %) | 20,7 → 25,5 s (+23 %) |
| Ouverture + première lecture par id | 12,0–14,2 → 10,2–10,9 s | 14,9–15,4 → 15,6–15,8 s | 0,13–0,32 → 0,33–0,45 s | 0,28–0,36 → 0,49–1,14 s | 0,13–0,32 → 0,63–0,72 s | 0,28–0,36 → 0,87–1,09 s |
| Q2 sur l'année, algorithme commun | 79 → 246 ms (+210 %) | 314 → 476 ms (+52 %) | 1,9 → 2,1 ms | 4 → 4 ms | 1,9 → 1,4 ms | 4 → 6 ms |
| Q3, algorithme commun | 2 577 → 7 241 ms (+181 %) | 8 254 → 14 141 ms (+71 %) | 19 → 18 ms | 42 → 45 ms | 19 → 19 ms | 42 → 45 ms |
| Q2 depuis un numéro de service, algorithme commun | 1 546 → 3 192 ms (+106 %) | 3 786 → 6 308 ms (+67 %) | 17 → 18 ms | 47 → 44 ms | 17 → 18 ms | 47 → 45 ms |
| Q4, co-présence | 1,3 → 1,6 ms | 2 → 3 ms | 1,2 → 1,1 ms | 2 → 3 ms | 1,2 → 1,1 ms | 2 → 2 ms |
| Q5, hexagone | 0,6 → 0,6 ms | 1 → 1 ms | 1,2 → 1,1 ms | 2 → 3 ms | 1,2 → 1,3 ms | 2 → 2 ms |
| Q6, histogramme | 0,4 → 0,4 ms | 1 → 1 ms | < 0,1 ms | < 1 ms | < 0,1 ms | < 1 ms |
| Q7, plein texte | 72 → 155 ms (+116 %) | 183 → 277 ms (+51 %) | 1,7 → 1,5 ms | 3 → 3 ms | 1,7 → 2,8 ms | 3 → 2 ms |
| Q8, rectangle de 2 km | 191 → 294 ms (+54 %) | 372 → 490 ms (+32 %) | 6,7 → 7,8 ms | 10 → 9 ms | 6,7 → 7,0 ms | 10 → 8 ms |
| Q8, 1 000 premiers résultats | 6,0 → 10,0 ms (+67 %) | 15 → 18 ms (+20 %) | 0,3 → 0,3 ms | 1 → 1 ms | 0,3 → 0,3 ms | 1 → 1 ms |
| Q2 et Q3, noyau | inchangés | inchangés | inchangés | inchangés | inchangés | inchangés |
| Sur disque | 1 520 → 1 527 Mo | idem | 362 → 362 Mo | idem | 362 → 362 Mo | idem |

**Lecture**
- **Les deux moteurs ne paient pas le chiffrement au même endroit**, et le critère « surcoût inférieur à 30 % » ne se lit pas de la même façon des deux côtés :
  - SQLite3MC déchiffre chaque page lue sur disque, à chaque requête. Les requêtes qui lisent beaucoup de pages (Q2 et Q3 par l'algorithme commun, Q7, Q8) **dépassent les 30 %** : de +32 à +210 %, plus sous Chromium que sous Firefox. Celles qui en lisent peu (Q4 à Q6) et les parcours du noyau en mémoire ne bougent pas.
  - Segments déchiffre une fois, à l'ouverture, tout ce qu'il charge (202 Mo), puis travaille sur des données en clair en mémoire. **Ses requêtes ne bougent pas** (écarts dans le bruit, sur des durées de 0,3 à 45 ms). Le coût se reporte sur l'ouverture : ×2 à ×4 en relatif, soit 0,3 à 1,1 s en absolu, contre 10 à 16 s pour sqlite3mc, qui reconstruit son graphe à chaque ouverture.
- **Ce n'est pas le modèle de mémoire du §6.** Le §6 prévoit que les blocs déchiffrés ne vivent que dans un cache borné. Ici, segments garde en clair, pendant toute la session, environ 202 Mo de tableaux typés (graphe, colonnes des positions, index et colonnes des messages), plus 32 blocs de 256 Kio au plus pour les lectures par id. SQLite3MC, lui, ne garde en clair que son cache de pages (64 Mo ici) et le graphe reconstruit (102 Mo). Un segments à cache borné paie du déchiffrement pendant les requêtes : mesuré au §9.5.
- **Import** : sous le seuil pour SQLite3MC (+7 et +22 %) et pour segments XChaCha (+19 et +23 %). Le +53 % de segments AES sous Chromium vient de l'écriture OPFS (9,2 s contre 1,0 s en clair et 3,5 s en XChaCha) et non du chiffre : sceller 362 Mo à 1,2 Go/s prend environ 0,3 s. Cette écriture varie déjà fortement sous Chromium d'un passage à l'autre (§9.1 et §9.2).
- **Ouverture de SQLite3MC** : non concluante. La mesure est dominée par la reconstruction du graphe (10 à 16 s), dont la variation d'un passage à l'autre dépasse l'écart dû au chiffrement. Sous Chromium, la variante chiffrée s'ouvre même plus vite que la variante en clair.
- **AES-GCM contre XChaCha** : sur segments, la différence ne se voit qu'à l'ouverture sous Chromium (0,33–0,45 contre 0,63–0,72 s). Sous Firefox, les deux sont proches et dispersées (0,49 à 1,14 s), peut-être à cause des allers-retours asynchrones de WebCrypto (un par bloc, environ 800 blocs à l'ouverture) : non vérifié. Le §6 garde XChaCha pour ses nonces de 192 bits et son exécution synchrone. Le banc ne montre pas AES-GCM « nettement plus rapide » de bout en bout, sauf à l'ouverture sous Chromium.
- **En absolu, chiffré contre chiffré**, l'écart du §9.2 se creuse : Q7 155 ms contre 1,5 à 2,8 ms (Chromium), Q8 294 contre 7 à 8 ms, Q2 sur l'année par l'algorithme commun 246 contre 1,4 à 2,1 ms.

**Limites**
- Pas de hiérarchie de clés : pas de clé de données enveloppée ni de `rekey`, pas de sous-clés par fichier. Les noms de fichiers des segments ne sont pas opaques, et leurs tailles restent visibles.
- Sans clé, segments n'a pas de sommes de contrôle par bloc (xxh3 au §6) : la corruption d'un segment en clair n'est pas détectée.
- La clé XChaCha n'est pas effacée à la fermeture : `nd_clear_key` existe dans le module Rust, mais rien ne l'appelle (le §6 exige l'effacement à `close()`). La clé AES reste dans un `CryptoKey` non extractible, jusqu'au ramasse-miettes.
- Pas de tests de crash ni de fuzzing (§6). Pas de mesure de la mémoire du Worker.
- Le nombre de blocs déchiffrés par les lectures par id n'est pas relevé : le compteur repart de zéro à chaque réouverture, et la dernière a lieu juste avant le relevé.
- La signature cosign du build SQLite3MC n'a pas été vérifiée, seulement sa somme SHA-256.
- Sous Firefox, `performance.now()` est arrondi à la milliseconde.

**Ce qui est vérifié pour D1 (§2)** : build officiel et licence MIT ; fonctionnement sur `opfs-sahpool` sous Chromium et Firefox ; clé brute ; mauvaise clé refusée ; ce qui reste en clair (le chemin logique, pas l'en-tête SQLite). Les tests de crash sont faits au §9.4.

**Reste à faire pour trancher entre A′ et B**
1. ~~Delta (banc 6), avec ses tests de crash~~ : fait pour D1 au §9.4.
2. ~~Segments avec un cache borné de blocs déchiffrés (modèle du §6)~~ : mesuré au §9.5.
3. Hiérarchie de clés et noms de fichiers opaques (§6).
4. A/B entre TypeScript et Rust sur le noyau (banc 2) : il n'est utile que si un cas reste lent, ce qui n'est le cas d'aucune requête aujourd'hui. Un cœur ChaCha20 vectorisé à la main ne se justifie que si le déchiffrement devient le point dur avec le cache borné (point 2).

### 9.4 Banc 6 : le delta en option D1 (2026-11-07, Chromium 156 et Firefox 157)

**Verdict : D1 passe les tests de crash du banc 6 dans les deux navigateurs.** On le garde pour le delta, avec trois limites :
- ces tests couvrent le plantage d'un onglet ou du navigateur, **pas la coupure de courant ni le plantage du système** ;
- le quota n'a pas été testé ;
- le chemin logique reste en clair.

Le journal maison (D2) n'a pas été construit : le critère du §9 ne le demande que si D1 échoue.

Fichiers `bench/results/2026-11-07-delta-{chromium,firefox}-d1.json`. Code (retiré le 2026-11-08, option abandonnée) : `bench/delta-run.ts` (pilote Playwright), `bench/delta-main.ts` (scénarios), `bench/delta-worker.ts` (une connexion par Worker). Commande : `npm run bench:delta -- --browsers chromium,firefox --label …`.

**Montage**
- Même binaire que les variantes `sqlite3mc` du §9.3 (SQLite3MultipleCiphers 2.6.1, SIMD128), posé sur `opfs-sahpool`. Il est mesuré sans clé, puis avec une clé brute en ChaCha20-Poly1305.
- Réglages constatés : `journal_mode = delete` (rollback), `synchronous = 2` (FULL), pages de 8 Kio, cache de 16 Mio.
- Le schéma est celui d'un petit delta : une table `docs` (id, appelant, appelé, horodatage, document JSON), sans rowid, avec deux index (appelant, temps) et (appelé, temps). Il est versionné par `user_version`, et une version plus récente que celle du code est refusée.
- Les documents sont simulés et déterministes. Chacun porte un marqueur ASCII propre à la phase, que l'on cherche ensuite en clair dans tous les fichiers OPFS. Le passage sans clé sert de témoin : le scan y retrouve **tous** les marqueurs, dans la base comme dans le journal chaud (le fichier de journal d'environ 1,25 Mo contient en clair les anciennes pages des documents retouchés).

**Écritures courantes** (médiane de 3 passages, base neuve à chaque passage)

| | Chromium sans clé | Chromium avec clé | Firefox sans clé | Firefox avec clé |
|---|---|---|---|---|
| 20 000 documents, 1 transaction | 477 ms | 526 ms | 213 ms | 258 ms |
| 20 000 documents, 200 transactions de 100 | 3,97 s | 5,63 s | 9,77 s | 12,46 s |
| une transaction de 100 documents, p50 / p95 | 19 / 26 ms | 27 / 48 ms | 49 / 60 ms | 62 / 78 ms |
| 500 retouches, 1 transaction | 13 ms | 12 ms | 16 ms | 13 ms |
| 500 retouches, une transaction chacune, p50 / p95 | 1,9 / 2,6 ms | 2,0 / 2,7 ms | 3 / 4 ms | 4 / 5 ms |
| 500 suppressions, 1 transaction | 25 ms | 35 ms | 94 ms | 127 ms |
| réouverture après fermeture propre (module + base ; la première lecture ajoute 1 à 6 ms) | 98 ms | 86 ms | 135 ms | 151 ms |
| taille sur disque (39 500 documents) | 13,6 Mo | 13,5 Mo | 13,6 Mo | 13,5 Mo |

- Le chiffrement coûte **+10 à +21 %** sur un gros lot, et **+27 à +42 %** sur les lots de 100 validés un par un, ce qui frôle ou dépasse le seuil de 30 %. Sur une retouche isolée, il se voit à peine (Firefox arrondit à la milliseconde). Le coût d'une validation croît avec le nombre de pages touchées (19 ms pour 100 documents contre 1,9 ms pour une retouche sous Chromium). La part du `flush()` (`synchronous = FULL`) et celle des pages d'index n'ont pas été séparées : non mesuré. Firefox valide 1,6 à 2,6 fois plus lentement que Chromium.
- La taille ne change pas avec la clé : le surcoût par page de SQLite3MC est absorbé dans les pages de 8 Kio.
- Ces chiffres valent pour un delta de quelques dizaines de milliers de documents. Ils ne se comparent pas aux opérations du §9.3, mesurées sur la base entière de 5 M d'appels.

**Tests de crash**

Une longue transaction retouche 3 000 documents déjà validés (leurs anciennes pages partent dans le journal), puis en insère 200 000, en signalant l'avancement toutes les 10 000 lignes. Elle dure environ 2,7 s sous Chromium. Le cache de 16 Mio déborde : des pages modifiées sont donc écrites dans la base **avant** la validation, jusqu'à 36 Mo après 120 000 lignes. Le retour arrière par le journal est donc réellement exercé.

| Interruption | Points | Chromium (sans / avec clé) | Firefox (sans / avec clé) |
|---|---|---|---|
| `Worker.terminate()` | 6 points d'avancement, au début de la validation, juste après | 8/8 et 8/8 | 8/8 et 8/8 |
| SIGKILL de tous les processus du navigateur | 20 000 et 120 000 lignes insérées, juste après la validation ; ×2 | 6/6 et 6/6 | 6/6 et 6/6 |
| mauvaise clé, puis absence de clé | — | refusées (`SQLITE_NOTADB`), base intacte avec la bonne clé | idem |

- Un test réussit si `PRAGMA integrity_check` répond `ok` et si la base est **exactement** dans l'état d'avant (même empreinte de tous les documents) ou dans celui d'après, jamais un mélange : c'est l'atomicité. Une fois la validation signalée, l'état d'après est exigé : c'est la durabilité, vérifiée 4 fois sur 4 par navigateur après un SIGKILL.
- **Sous Chromium, `Worker.terminate()` n'est pas un crash fiable** : un Worker occupé va parfois au bout de sa transaction (dans le fichier versionné, état d'après aux points `progress:15` et `progress:19`, alors que la validation n'a lieu qu'à 2,7 s ; dès `progress:6` lors d'un passage d'essai). Sous Firefox, l'arrêt est immédiat : même au signal « validation en cours », on retrouve l'état d'avant. Le SIGKILL interrompt bien dans les deux navigateurs (état d'avant à 20 000 et 120 000 lignes insérées).
- **Après un crash, Chromium garde les fichiers du pool jusqu'à 2,2 s** : les handles d'un Worker terminé ne sont pas relâchés tout de suite. Une réouverture qui réessaie trop vite s'enraye, car chaque essai raté reprend des handles. Le banc attend donc que tous les fichiers soient libres, en les sondant un par un avec des handles qu'il referme aussitôt. NeuroneDB devra faire de même à l'ouverture. À la fermeture propre, `pauseVfs()` relâche les handles sans délai. Sous Firefox, la reprise après un arrêt du Worker prend 0,14 à 0,57 s. Après un SIGKILL, dans un navigateur relancé, elle prend 0,1 à 0,5 s dans les deux navigateurs.

**Ce qui reste en clair** (avec clé)
- Aucun des marqueurs de données : ni dans la base, ni dans le journal chaud laissé par un crash (scanné avant la reprise), ni après la reprise. Le témoin sans clé les y trouve tous.
- **Le chemin logique** (`/delta.sqlite3`, `/delta.sqlite3-journal`) est écrit en tête de chaque fichier du pool (§9.3). Les noms des fichiers OPFS, eux, sont opaques (`.opfs-sahpool/.opaque/…`).
- Après une validation ou une reprise, les fichiers du pool qui servaient au journal sont ramenés à 4 096 octets (l'en-tête du pool) : leur contenu est tronqué, pas seulement marqué libre. Ce que le système de fichiers garde des blocs libérés n'est pas vérifié.
- Les tailles de fichiers restent visibles : celle de la base trahit le volume du delta.

**Module** : `sqlite3.wasm` de SQLite3MC fait 1 028 Kio (456 Kio après gzip -9), contre 849 Kio (393 Kio) pour le build officiel. Son JS fait 435 Kio (93 Kio après gzip), contre 628 Kio (170 Kio). En tout, environ 550 Kio compressés, chargés à l'ouverture et pas à l'import du package. En option B, c'est un module de plus à côté du noyau Rust (§2).

**Limites**
- **Coupure de courant et plantage du système : non testés.** Un SIGKILL laisse dans le cache du système d'exploitation ce que le navigateur a déjà écrit. `synchronous = FULL` fait appeler `flush()` au VFS à chaque validation, mais rien ici ne vérifie que le navigateur et le système vont jusqu'au disque.
- **Quota : non testé.** Sous Firefox, la préférence `dom.quotaManager.temporaryStorage.fixedLimit` (100 Mio) n'a pas limité OPFS : plus de 3 Go ont été écrits avant l'arrêt manuel du passage. Le scénario `quota` existe (`--scenarios quota`, plafonné à 256 Mo), mais il lui faut un autre moyen d'imposer une limite. Sous Chromium, on n'en connaît pas de simple.
- Un seul client par base : le pool SAH prend tous ses fichiers en exclusivité. L'ouverture de la même base par deux Workers (ZN et un plugin, par exemple) n'est pas traitée ici.
- Non testés non plus : la corruption (bit modifié dans une page, page déplacée) et `PRAGMA rekey`.
- Une seule machine, et des passages de 3 mesures : les écarts de moins de 20 % entre navigateurs ne sont pas significatifs.

### 9.5 Banc 1, quatrième étape : segments avec un cache borné de blocs déchiffrés (2026-11-07, Chromium 156 et Firefox 157)

**Verdict**
- **Le chiffrement coûte peu tant que les blocs dont une requête a besoin tiennent dans le cache.** C'est le cas des requêtes spatiales à partir de 64 Mio, et de presque toutes les requêtes à 256 Mio.
- **Dès que ces blocs ne tiennent plus dans le cache, le chiffrement coûte beaucoup.** Chaque cas redéchiffre ce dont il a besoin, et le déchiffrement prend alors 24 à 81 % du temps avec AES-GCM, 59 à 88 % avec XChaCha20 (Q7 excepté : ses blocs tiennent dans le cache). Le surcoût par rapport à la même pagination sans chiffre dépasse alors largement le seuil de 30 % : × 2 à × 16. Plus le cache est petit, plus de requêtes sont dans ce cas.
- **En temps absolu, segments paginé et chiffré reste bien plus rapide que SQLite3MC chiffré** sur les requêtes lourdes. Avec un budget de 64 Mio, proche des 64 Mo de cache de pages de SQLite3MC, et au p95 sous Chromium :

| Requête | SQLite3MC avec clé (§9.3, algorithme commun, cache de pages de 64 Mo) | Segments AES, 64 Mio | Segments XChaCha, 64 Mio |
|---|---|---|---|
| Q2 sur l'année | 246 ms | 13 ms | 27 ms |
| Q3 | 7 241 ms | 390 ms | 1 258 ms |
| Q2 depuis un numéro de service | 3 192 ms | 610 ms | 1 105 ms |
| Q8, rectangle de 2 km | 294 ms | 138 ms | 96 ms |

  Ces deux colonnes viennent de deux passages différents. Dans le passage du §9.5, la référence `segments` en mémoire est **1,2 à 5 fois plus lente** que dans celui du §9.3, sur la même machine et avec les mêmes navigateurs (par exemple Q4 : 1,2 → 6,0 ms ; Q3 : 19 → 39 ms ; Q8 : 6,7 → 14,6 ms au p95 sous Chromium). La cause n'est pas identifiée : charge ou fréquence de la machine, non mesurées. L'écart joue contre segments : la comparaison absolue est donc prudente. La variante « noyau » de SQLite3MC (Q2 et Q3 en quelques ms) n'entre pas dans ce tableau : elle garde 102 Mo de graphe en clair en mémoire, comme `segments` tout en mémoire.
  Sur les petites requêtes, c'est l'inverse : SQLite3MC avec clé répond en 0,4 à 10 ms (Q1, Q2 à 2 sauts sur 30 jours, Q4, Q5, Q6, Q8 limité à 1 000 résultats), et segments AES à 64 Mio en 0,6 à 91 ms, soit 1,4 à 110 fois plus lentement. C'est surtout le coût CPU de la pagination (voir **Lecture**), puis la taille des blocs.
- **Le critère du §9 (« surcoût de chiffrement inférieur à 30 % ») ne départage plus A′ et B.** Il est relatif au même moteur sans clé. Sous cache borné, ni SQLite3MC (+32 à +210 %, §9.3) ni segments ne le tiennent sur les requêtes lourdes. Appliqué à la lettre (« sinon, on revient à l'option A »), il renverrait à A′, qui échoue au même test et perd en temps absolu sur toutes les requêtes lourdes.
- **Décision (2026-11-07) : on garde le critère relatif de 30 % ; à défaut, on juge en absolu**, l'option B chiffrée contre A′ chiffrée, au même budget de mémoire. Sur la requête que vise le critère, Q2 sur l'année (p95, même budget, sans chiffre → avec chiffre) :

  | Budget | Chromium, AES | Chromium, XChaCha | Firefox, AES | Firefox, XChaCha |
  |---|---|---|---|---|
  | 16 Mio | 5,8 → 20 ms (× 3,4) | 5,8 → 24 ms (× 4,1) | 9 → 19 ms (× 2,1) | 9 → 30 ms (× 3,3) |
  | 64 Mio | 4,3 → 13 ms (× 3,0) | 4,3 → 27 ms (× 6,3) | 6 → 10 ms (+67 %) | 6 → 18 ms (× 3,0) |
  | 256 Mio | 4,4 → 4,5 ms (+2 %) | 4,4 → 4,8 ms (+9 %) | 6 → 4 ms | 6 → 9 ms (+50 %) |

  - **En relatif**, l'option B tient le critère avec un cache de 256 Mio sous Chromium. Elle ne le tient pas à 16 ou 64 Mio. Sous Firefox, à 256 Mio, la résolution de 1 ms ne permet pas de conclure.
  - **En absolu**, l'option B chiffrée l'emporte à tous les budgets mesurés. Sur Q2 sur l'année, elle met 13 à 27 ms à 64 Mio, et 20 à 30 ms à 16 Mio. SQLite3MC avec clé et son cache de 64 Mo met 246 ms sous Chromium et 476 ms sous Firefox (§9.3, autre passage, dont la référence était plus rapide). Elle l'emporte aussi sur Q3, Q2 depuis un numéro de service et Q8, et fait jeu égal sur Q7 (111 à 144 ms contre 155 ms). Elle perd sur les petites requêtes (Q1, Q2 sur 30 jours, Q4, Q5), qui restent sous 100 ms des deux côtés.
  - **Conclusion : l'option B passe le critère**, en relatif à 256 Mio sous Chromium et en absolu à tous les budgets. L'autre moitié du critère, l'écart sur l'import et la taille, est déjà mesurée (§9.2 et §9.3) : chiffré, segments importe 6 à 9 fois plus vite (21 à 27 s contre 162 à 180 s) et occupe 3 à 4 fois moins de place (362 à 492 Mo contre 1 527 Mo). Pour faire tenir le critère relatif à un budget plus petit, les leviers sont la taille des blocs et la disposition des colonnes (voir **Lecture**).

Fichiers `bench/results/2026-11-07-large-{segments,segments-paged-c*,segments-aes-paged-c*,segments-xchacha-paged-c*}-{chromium,firefox}-paged.json`. La référence en mémoire, `segments`, a été remesurée dans le même passage. Comparaisons à `mismatches: []` dans les deux navigateurs : **les dix moteurs ou budgets donnent les mêmes résultats sur Q1 à Q8.**

**Montage**
- Même format sur disque que §9.2 et §9.3 : blocs scellés de 256 Kio. Trois moteurs, `segments-paged`, `segments-aes-paged` et `segments-xchacha-paged` (`bench/engines/segmentsPaged.ts`), et trois budgets de cache : 16, 64 et 256 Mio (`--cache 16,64,256`). La base est importée une fois par moteur, puis réutilisée pour chaque budget.
- **Le témoin sans chiffre (`segments-paged`) mesure la pagination seule.** L'effet du chiffre est l'écart entre ce témoin et `*-aes-paged` ou `*-xchacha-paged`, au même budget.
- Le cache (`bench/engines/paged.ts`) :
  - une requête annonce les plages qu'elle va lire ; les blocs manquants sont lus puis déchiffrés **en lot** (`Promise.all`, ce qui laisse WebCrypto paralléliser), et épinglés jusqu'à la fin de l'étape ;
  - les blocs les plus anciens sont ensuite évincés au-delà du budget, et **remis à zéro** ;
  - les étapes sont découpées en lots dont les blocs tiennent dans le budget : front de parcours (traité par id croissant, et rendu dans l'ordre du front), blocs spatiaux, listes de lignes.
- **Ce qui est borné, c'est le clair résident, pas la mémoire.** Chaque fichier paginé a un tampon à sa taille pleine, dont seuls les blocs présents sont non nuls. Les pages déjà écrites restent engagées par le système : la mémoire occupée peut monter jusqu'à la taille des fichiers ouverts, plusieurs centaines de Mo sur le jeu large. **Ce banc ne montre donc pas qu'un dossier de 5 M d'événements tient dans 16 Mo de mémoire.** Il faudrait pour cela un autre montage, qui libère les tampons pour de bon.
- Pas de variante « noyau » en mode paginé : seul l'algorithme commun est mesuré. Le noyau lit les tableaux directement, sans annoncer ses lectures.
- Compteurs par cas, dans `queries[].stats` : blocs lus, temps de déchiffrement, temps de lecture, évictions, pic de blocs épinglés.

**Requêtes** (p95 en ms, algorithme commun ; « mém. » : `segments` tout en mémoire, remesuré dans ce passage ; colonnes : sans chiffre / AES-GCM / XChaCha20)

| Requête | Chromium, mém. | Chromium, 16 Mio | Chromium, 64 Mio | Chromium, 256 Mio | Firefox, mém. | Firefox, 16 Mio | Firefox, 64 Mio | Firefox, 256 Mio |
|---|---|---|---|---|---|---|---|---|
| Q1, voisins communs | 0,1 | 1,0 / 4,6 / 4,8 | 1,3 / 4,6 / 9,8 | 1,5 / 3,7 / 5,4 | 1 | 2 / 3 / 4 | 1 / 4 / 9 | 2 / 4 / 10 |
| Q2, 2 sauts, 30 jours | 0,3 | 1,2 / 5,0 / 10 | 1,6 / 5,5 / 12 | 1,8 / 3,0 / 6,4 | 1 | 3 / 5 / 8 | 2 / 4 / 8 | 2 / 4 / 13 |
| Q2, 3 sauts, 30 jours | 1,8 | 20 / 123 / 207 | 17 / 99 / 267 | 4,8 / 5,4 / 17 | 4 | 29 / 104 / 196 | 22 / 67 / 158 | 5 / 4 / 18 |
| Q2, 2 sauts, l'année | 3,9 | 5,8 / 20 / 24 | 4,3 / 13 / 27 | 4,4 / 4,5 / 4,8 | 6 | 9 / 19 / 30 | 6 / 10 / 18 | 6 / 4 / 9 |
| Q3, plus court chemin | 39 | 119 / 513 / 807 | 77 / 390 / 1 258 | 49 / 64 / 38 | 63 | 139 / 623 / 729 | 125 / 266 / 540 | 80 / 58 / 109 |
| Q2 depuis un numéro de service | 40 | 143 / 619 / 1 030 | 87 / 610 / 1 105 | 34 / 43 / 32 | 143 | 188 / 607 / 951 | 143 / 278 / 669 | 81 / 58 / 98 |
| Q4, co-présence | 6,0 | 1 715 / 11 372* / 21 189* | 92 / 91 / 66 | 87 / 102 / 73 | 3 | 1 752 / 7 796 / 12 280* | 129 / 130 / 113 | 189 / 144 / 181 |
| Q5, hexagone | 3,6 | 777 / 3 927 / 11 232* | 57 / 65 / 42 | 64 / 90 / 66 | 3 | 810 / 2 568 / 7 701* | 84 / 80 / 72 | 115 / 80 / 98 |
| Q6, histogramme | 0,1 | 0,2 / 0,7 / 1,4 | 0,2 / 0,6 / 1,3 | 0,1 / 0,1 / 0,1 | 0 | 1 / 1 / 3 | 1 / 1 / 2 | 0 / 0 / 0 |
| Q7, plein texte | 8,0 | 184 / 87 / 161 | 135 / 144 / 111 | 168 / 264 / 157 | 6 | 135 / 121 / 181 | 204 / 144 / 188 | 251 / 137 / 208 |
| Q8, rectangle de 2 km | 15 | 3 537 / 27 232* / 44 410* | 109 / 138 / 96 | 102 / 153 / 86 | 21 | 4 176 / 14 756* / 46 716* | 184 / 145 / 167 | 173 / 116 / 184 |
| Q8, 1 000 premiers | 0,6 | 130 / 868 / 2 428 | 22 / 25 / 31 | 21 / 38 / 22 | 1 | 217 / 502 / 1 671 | 42 / 35 / 73 | 36 / 28 / 41 |

\* Budget de temps de 120 s par requête épuisé : seuls les premiers cas tirés ont été mesurés, et le p95 porte sur moins de cas. Firefox arrondit les durées à la milliseconde.

**Ouverture et mémoire en clair**

| | Tout en mémoire | Paginé, 16 Mio | Paginé, 64 Mio | Paginé, 256 Mio |
|---|---|---|---|---|
| Ouverture, Chromium | 0,51 s | 0,07 à 0,13 s | 0,07 à 0,13 s | 0,06 à 0,15 s |
| Ouverture, Firefox | 0,32 s | 0,16 à 0,23 s | 0,19 à 0,25 s | 0,17 à 0,29 s |
| Clair résident en permanence | 202 Mo | 5,3 Mo | 5,3 Mo | 5,3 Mo |
| Pic de clair résident pendant les requêtes | — | 32 Mo | 95 Mo | 149 Mo |

- Le clair résident en permanence, environ 5 Mo, comprend : l'en-tête, le dictionnaire des numéros et sa table, les offsets du CSR et de l'index (numéro, temps), les rectangles de Hilbert, et les termes et offsets de l'index inversé. S'y ajoutent les dictionnaires des cellules et IMEI après la première lecture par id. **Le dictionnaire des numéros, ce sont des identifiants en clair** : un moteur abouti le paginerait aussi.
- Le pic dépasse le budget quand les blocs épinglés d'une seule étape ne tiennent pas dedans, par exemple les colonnes d'un bloc spatial de 128 points dispersés dans le fichier. La borne réelle est donc « budget, ou le plus gros lot d'une étape s'il est plus grand ».
- Les copies de travail d'une requête (listes de lignes, clés de temps, résultats) vivent dans le tas JS le temps de la requête, en dehors de ce compte.

**Lecture**
- **La disposition des colonnes compte plus que le chiffre pour les requêtes spatiales.** Les coordonnées sont rangées dans l'ordre d'import, et l'index de Hilbert renvoie vers des lignes dispersées : un bloc spatial de 128 points touche souvent toute la colonne : une colonne de 2 M de positions fait 8 Mo, soit 31 blocs de 256 Kio, et les quatre colonnes d'une étape font 32 Mio, d'où le pic à 32 Mo pour un budget de 16 Mio. À 16 Mio, Q8 lit environ 35 000 blocs par cas (8,6 Gio), même sans chiffre. Ranger les colonnes des positions dans l'ordre de Hilbert (§3, §5) réduirait ce volume. Non fait ici, pour garder le format du §9.2.
- **La taille des blocs compte pour les petites requêtes.** Q1 et les petits Q2 lisent 4 à 6 blocs de 256 Kio par cas pour quelques entrées : 0,1 à 2 ms en mémoire, 3 à 13 ms chiffré. Le §6 laisse le choix entre 64 Kio et 1 Mio. Des blocs de 64 Kio diviseraient ce volume par 4 : non mesuré.
- **AES-GCM contre XChaCha20** : quand le cache sature, XChaCha est 1,2 à 3,2 fois plus lent qu'AES. Ce sont les écarts de débit du §9.3, et AES profite en plus du déchiffrement en lot. Quand le cache suffit, les deux se valent.
- **La pagination a aussi un coût CPU propre à cette implémentation.** À 64 et 256 Mio, sans chiffre et sans presque aucune lecture, les requêtes spatiales restent 7 à 40 fois plus lentes qu'en mémoire, et Q7 17 à 42 fois. Le découpage en lots tient une table de clés texte par ligne demandée. Ce coût ne vient pas du chiffrement (le témoin le paie aussi), mais il fausse la comparaison avec le mode « tout en mémoire ». Il est aussi bruité : Q7 à 16 Mio prend 184 ms sans chiffre contre 87 ms avec AES sous Chromium.

**Limites**
- Une seule taille de bloc (256 Kio), une seule disposition (ordre d'import), un seul segment, pas de partitions.
- Les cas se suivent avec un cache chaud : chaque cas profite des blocs laissés par les précédents. Une requête isolée, cache froid, coûte davantage.
- Le noyau de parcours n'est pas mesuré en mode paginé.
- La mémoire allouée n'est pas bornée, seul le clair l'est (voir **Montage**).

### 9.6 Banc 1, cinquième étape : ordre de Hilbert, blocs de 64 Kio, cache plus léger (2026-11-07, Chromium 156 et Firefox 157)

**Verdict**
- **L'ordre de Hilbert et le cache plus léger règlent les requêtes spatiales et le plein texte.** Sans chiffre et à 16 Mio de budget, Q4 passe de 1 715 à 1,6 ms au p95, Q8 de 3 537 à 9 ms, Q7 de 184 à 9 ms (Chromium). Ces gains, de 20 à 1 000 fois, dépassent de loin la variation de la machine d'un passage à l'autre (× 5 au plus, §9.5). Avec AES-GCM, ces requêtes paient 0 à 16 % de déchiffrement dans les deux navigateurs, même à 16 Mio : elles tiennent le critère. Q8 limité à 1 000 résultats fait exception en relatif, mais reste sous 5 ms.
- **Les blocs de 64 Kio divisent par 2 à 4 le coût des petites requêtes chiffrées.** Avec AES et 64 Mio de cache sous Chromium, Q1 passe de 1,9 à 0,9 ms, Q2 sur 30 jours de 2,7 à 1,1 ms et Q2 sur l'année de 5,5 à 2,6 ms. Les parcours lourds n'en profitent presque pas : Q3 passe de 293 à 253 ms.
- **Sur Q2 sur l'année, la requête du critère, AES-GCM est au seuil, et XChaCha20 nettement au-dessus** (tableau ci-dessous). Avec des blocs de 64 Kio, selon la méthode, le budget et le navigateur, AES coûte de +18 à +69 %, et XChaCha de +44 à +200 %.
- **Les parcours de graphe lourds** (Q3, Q2 à 3 sauts, Q2 depuis un numéro de service) **restent au-delà du seuil** : de +67 à +149 % avec AES, de +176 à +365 % avec XChaCha (méthode « déchiffrement », blocs de 64 Kio). Leurs blocs de CSR ne tiennent pas dans 64 Mio et sont redéchiffrés à chaque cas. En absolu, ils restent sous le temps de SQLite3MC chiffré (§9.5) : Q3 prend 253 à 394 ms avec AES, contre 7 241 ms.
- **Le choix du chiffre compte plus que prévu au §6.** Sous cache borné, XChaCha20 (Rust/WASM, sans cœur vectorisé) coûte 2 à 4 fois plus qu'AES-GCM (WebCrypto, déchiffré en lot). Le §6 retenait XChaCha pour ses nonces de 192 bits et son exécution synchrone. Ici, l'exécution asynchrone d'AES ne gêne pas, puisque `ensure` est déjà asynchrone. **À décider avec l'étape 1 (DESIGN) : AES-GCM comme chiffre principal, ou un cœur ChaCha20 vectorisé.**

Fichiers `bench/results/2026-11-07-large-{segments,segments-paged-b*-c*,segments-aes-paged-b*-c*,segments-xchacha-paged-b*-c*}-{chromium,firefox}-leviers.json`. Comparaisons à `mismatches: []` dans les deux navigateurs, pour les quinze moteurs ou réglages. Sur le jeu small, le format v3 en mémoire donne exactement les mêmes résultats que le format v2 (18 requêtes, mêmes empreintes).

**Ce qui a changé depuis le §9.5**
- **Format v3** (`FORMAT_VERSION = 3`) : les lignes des positions sont rangées dans l'ordre de Hilbert, et `positions.orig.u32` garde la ligne d'import pour les identifiants implicites. Un bloc spatial de 128 points est donc une plage contiguë de lignes. L'index (numéro, temps) est construit sur les lignes d'import puis renuméroté : même ordre, égalités comprises. Le fichier `positions.hilbert.order.u32` disparaît. La taille des blocs de scellement est fixée à l'import (`sealBlockBytes` dans l'en-tête, qui reste toujours scellé en 256 Kio).
- **Cache plus léger** (`bench/engines/paged.ts`) : des clés numériques (id de fichier × 2^20 + bloc) remplacent les chaînes, et un marquage par époque remplace les ensembles. Les lots de lignes (`chunkedRows`) ne font aucune allocation par ligne.
- Pilote : `--block 64,256`. Une base par couple (moteur, taille de bloc), réutilisée pour chaque budget.

**Q2 sur l'année : surcoût du chiffrement, par deux méthodes**

« Différence » : p95 chiffré comparé au p95 du témoin sans chiffre, au même budget. « Déchiffrement » : temps passé à déchiffrer, rapporté au reste du temps de la requête, en moyenne sur les cas. La seconde méthode ne dépend pas du témoin, très bruité sous Firefox (souvent plus lent que les variantes chiffrées). Elle compte le temps d'attente du lot de déchiffrement : c'est un majorant raisonnable.

| Blocs, budget | Chromium, AES : différence / déchiffrement | Chromium, XChaCha | Firefox, AES | Firefox, XChaCha |
|---|---|---|---|---|
| 64 Kio, 16 Mio | +22 % / 69 % | +133 % / 200 % | non significatif / 25 % | non significatif / 103 % |
| 64 Kio, 64 Mio | +18 % / 38 % | +114 % / 128 % | +38 % / 41 % | +12 % / 44 % |
| 256 Kio, 16 Mio | +172 % / 97 % | +613 % / 191 % | +133 % / 46 % | +289 % / 233 % |
| 256 Kio, 64 Mio | +72 % / 84 % | +287 % / 265 % | non significatif / 26 % | +12 % / 153 % |

Firefox arrondit à la milliseconde : Q2 sur l'année y dure 8 à 35 ms, et le témoin sans chiffre y est parfois plus lent que les variantes chiffrées, d'où les différences non significatives.

**Requêtes** (p95 en ms, blocs de 64 Kio ; colonnes : sans chiffre / AES-GCM / XChaCha20 ; « mém. » : `segments` tout en mémoire, même passage)

| Requête | Chromium, mém. | Chromium, 16 Mio | Chromium, 64 Mio | Firefox, mém. | Firefox, 16 Mio | Firefox, 64 Mio |
|---|---|---|---|---|---|---|
| Q1, voisins communs | 0,1 | 1,3 / 0,6 / 1,1 | 0,3 / 0,9 / 1,3 | 0 | 4 / 2 / 2 | 1 / 3 / 4 |
| Q2, 2 sauts, 30 jours | 0,2 | 1,1 / 1,1 / 2,1 | 0,5 / 1,1 / 2,4 | 0 | 8 / 1 / 4 | 1 / 4 / 7 |
| Q2, 3 sauts, 30 jours | 1,8 | 14 / 63 / 144 | 6,4 / 25 / 70 | 3 | 120 / 74 / 151 | 18 / 56 / 65 |
| Q2, 2 sauts, l'année | 1,4 | 3,6 / 4,4 / 8,4 | 2,2 / 2,6 / 4,7 | 4 | 18 / 10 / 15 | 8 / 11 / 9 |
| Q3, plus court chemin | 19 | 84 / 394 / 712 | 57 / 253 / 466 | 102 | 460 / 353 / 720 | 174 / 391 / 509 |
| Q2 depuis un numéro de service | 17 | 86 / 472 / 894 | 57 / 248 / 471 | 43 | 395 / 903 / 911 | 239 / 433 / 478 |
| Q4, co-présence | 0,8 | 1,6 / 1,7 / 2,5 | 2,1 / 2,4 / 2,7 | 2 | 7 / 13 / 4 | 5 / 6 / 6 |
| Q5, hexagone | 0,4 | 0,7 / 1,1 / 0,9 | 1,0 / 1,1 / 1,0 | 1 | 4 / 4 / 2 | 3 / 5 / 3 |
| Q6, histogramme | 0,1 | 0,1 / 0,2 / 0,4 | 0,1 / 0,2 / 0,2 | 0 | 1 / 1 / 1 | 0 / 1 / 0 |
| Q7, plein texte | 2,3 | 8,9 / 10 / 10 | 8,8 / 9,1 / 11 | 3 | 28 / 33 / 15 | 26 / 23 / 19 |
| Q8, rectangle de 2 km | 2,3 | 9,1 / 11 / 13 | 11 / 11 / 14 | 7 | 22 / 22 / 19 | 23 / 19 / 18 |
| Q8, 1 000 premiers | 0,2 | 0,6 / 4,8 / 2,9 | 1,1 / 0,5 / 0,4 | 1 | 1 / 2 / 4 | 1 / 1 / 2 |

Aucun budget de temps n'a été dépassé. Avec des blocs de 256 Kio, les chiffres sont ceux des fichiers `*-b256-*`. Les requêtes spatiales y sont du même ordre ; les petites requêtes chiffrées sont 2 à 4 fois plus lentes.

**Ouverture, import et mémoire en clair** (format v3)
- Ouverture du moteur paginé : 44 à 108 ms sous Chromium et 117 à 659 ms sous Firefox, contre 264 et 266 ms tout en mémoire.
- Import complet, index et persistance compris : 18 à 21 s sous Chromium, comme au §9.3 (17,5 à 27 s). Sous Firefox, 26 à 50 s, contre 21 à 26 s au §9.3 : non expliqué, le réordonnancement de Hilbert ou la variation de la machine.
- Clair résident en permanence : 5,1 Mo. Pic pendant les requêtes : 32 Mo à 16 Mio de budget, 92 à 95 Mo à 64 Mio.

**Limites**
- Les mêmes que le §9.5 : seul le clair est borné, pas la mémoire allouée ; un seul segment ; cas successifs à cache chaud ; pas de noyau en mode paginé.
- Les deux méthodes de surcoût ne coïncident pas. La différence de p95 est bruitée, surtout sous Firefox. La part de déchiffrement compte l'attente du lot, qui peut chevaucher la lecture OPFS.
- Une seule machine. La référence en mémoire varie d'un passage à l'autre (×1,2 à 5 entre le §9.3 et le §9.5) : seules les colonnes d'un même passage se comparent finement.

## 10. Questions ouvertes

- **Segments et compaction** : la granularité des partitions (semaine, mois) et la politique de compaction (par niveaux, par paliers). *Réponse en partie (2026-11-07) : compaction par niveaux (DESIGN §7, État de la P1) ; la granularité des partitions reste ouverte.*
- **Format** : maison (des tampons de type Arrow dans des blocs chiffrés), parce que les bibliothèques JS de Parquet n'implémentent pas le chiffrement modulaire. L'interopérabilité passe par l'export en flux. *Réponse : format maison (DESIGN, décisions 2 et 18) ; export en flux par `exportCollection`, lecture Parquet en entrée (décision 20).*
- **Retouches de l'hôte** sur des lignes de segment : une surcouche par id, fusionnée à la lecture, suffit-elle à tous les cas (suppression, déplacement, fusion de deux entités) ?
- **Anti-retour arrière** : le compteur fourni par l'hôte doit-il être obligatoire ou optionnel ? *Réponse (2026-11-27, choix de l'utilisateur) : ni l'un ni l'autre ; hors périmètre en usage local, documenté (DESIGN §10).*
- **Plongements** :
  - la dimension (128 ou 256) et les poids αₖ de FastRP ;
  - la résolution H3 et la durée des créneaux de `P` ;
  - la fréquence de recalcul.

  *Réponse pour Q10 (2026-11-10) : pas de plongements structurels rangés par nœud ; `similarNodes` fait Adamic-Adar à la demande (DESIGN, décision 27). Les autres usages restent ouverts (P5).*
- **Arêtes non binaires** (un message à plusieurs destinataires, une réunion) : faut-il un hypergraphe, représenté par une matrice d'incidence entités × événements ?
- **Bases partagées** : une base par espace de travail de l'hôte, ou un corpus commun interrogé par plusieurs ? *Réponse : au choix de l'hôte, une base ouverte par un seul onglet (DESIGN, décision 11) ; ZN a pris une base par dossier (INTEGRATION §3).*
- **Classes de valeurs pour `V`** : comment découper automatiquement une propriété numérique ou une date sans schéma (quantiles du segment ? classes logarithmiques ?).
- **Motifs à injecter** dans le générateur pour les détecteurs qui n'ont pas encore de vérité de terrain (valeurs anormales, association improbable).

## Sources

- DuckDB-WASM et OPFS : [Persistent Databases in the Browser with DuckDB-Wasm and OPFS](https://duckdb.org/2026/09/18/opfs-wasm.html) (septembre 2026)
- Chiffrement dans DuckDB (natif) : [Storage and encryption in DuckDB](https://blobs.duckdb.org/events/duckdb-developer-meeting-1/storage-and-encryption-in-duckdb-lotte-felius.pdf)
- Memory64 : [web-features explorer](https://web-platform-dx.github.io/web-features-explorer/features/wasm-memory64)
- Parquet en JS : [hyparquet](https://github.com/hyparam/hyparquet)
- Parcours à direction optimisée : S. Beamer, K. Asanović, D. Patterson, *Direction-Optimizing Breadth-First Search*, SC 2012
- FastRP : H. Chen et al., *Fast and Accurate Network Embeddings via Very Sparse Random Projection*, CIKM 2019
- GraphBLAS : [graphblas.org](https://graphblas.org)
- SQLite3MultipleCiphers en wasm32 sur OPFS (usage constaté dans une crate tierce, non vérifié chez nous) : [walletkit-sqlite, cipher.rs](https://docs.rs/walletkit-sqlite/0.23.2/src/walletkit_sqlite/cipher.rs.html)
- Motifs temporels : A. Paranjape, A. Benson, J. Leskovec, *Motifs in Temporal Networks*, WSDM 2017
- Détection de salves : J. Kleinberg, *Bursty and Hierarchical Structure in Streams*, KDD 2002

# Mode opératoire : refaire la recherche sur la couche découverte

État au 2026-11-11. La couche découverte doit faire ressortir des comportements que personne ne cherche
nommément : un intermédiaire caché, un identifiant qui en remplace un autre, un rendez-vous qui se
répète. C'est la phase P5 (DESIGN §7), une phase de recherche : elle n'est engagée que si les requêtes
Q9 à Q14 sont retrouvées sur la vérité de terrain du jeu simulé (BIGDATA §4.3, §4.4 et §9, critères de
passage).

| Requête | Ce qu'elle doit retrouver | État |
|---|---|---|
| Q10 résolution d'identité | le nouveau numéro d'un membre qui change de téléphone, parmi les 5 premiers voisins de l'ancien | **évaluée** : banc `bench/fastrp-eval.ts`, `similarNodes` livré (DESIGN, décision 27) |
| Q9 qui se comporte comme X | les 8 membres du réseau caché, qui ne s'appellent jamais, ressortent mutuellement dans les k premiers | pas de banc |
| Q11 liens probables | le numéro-relais et les paires du réseau ressortent avant le bruit | pas de banc |
| Q12 périodicité | le rendez-vous du jeudi soir, avec le bon jour et le bon créneau | pas de banc |
| Q13 relais | le numéro-relais est le premier intermédiaire des membres, et ses relais temporels sont retrouvés | pas de banc |
| Q14 rupture | la date du changement de téléphone, à un jour près | pas de banc |

## 1. Préparer

```bash
cd neuronedb
npm install
npm run typecheck
```

Node 22 au moins (mesures de référence : Node 24.22, Linux, Intel Core i7-1365U, 12 cœurs, 31 Gio).

## 2. Générer le jeu de données simulé

Les données sont **entièrement simulées** : jamais de données réelles, ni dans le dépôt, ni dans un banc.

```bash
npm run generate -- --size medium            # data/medium/ : 20 000 identifiants, 500 000 appels (environ 2 s)
npm run generate -- --size large             # data/large/ : 200 000 identifiants, 5 M d'appels (environ 26 s, 1,2 Go)
npm run generate -- --size medium --seed autre-graine --out data/medium-b   # autre tirage, pour la robustesse
```

La même graine (`neuronedb-p0` par défaut) redonne exactement les mêmes données. `data/` est ignoré par
git.

Fichiers produits (`data/<taille>/`) :

| Fichier | Contenu |
|---|---|
| `identifiers-*.ndjson` | numéros (`msisdn`), avec leur IMEI et leur sorte (`kind`) |
| `calls-*.ndjson` | appels et SMS : `caller`, `callee`, `ts` (ms), `duration`, `cell`, `imei` |
| `positions-*.ndjson` | positions : `msisdn`, `ts`, `lat`, `lon`, précision, source |
| `messages-*.ndjson` | messages texte |
| `cells-*.ndjson` | sites d'antennes |
| `ground-truth.json` | **la vérité de terrain** (ci-dessous) |
| `manifest.json` | taille, graine, période (l'année 2025, UTC), comptes |

## 3. La vérité de terrain

Injectée par le générateur par-dessus le bruit de fond (`generator/generate.ts`, types dans
`generator/types.ts`) :

| Clé de `ground-truth.json` | Contenu | Requêtes |
|---|---|---|
| `network.members` | les 8 membres du réseau caché : aucun appel direct entre eux | Q9, Q11, Q13 |
| `network.relay` | le numéro-relais par lequel ils passent | Q11, Q13 |
| `network.meetings` | 48 rendez-vous le jeudi soir (21 h 15 à 23 h 10 UTC) au même endroit (`network.spot`), avec les présents (`attendees`) et les absents prévenus (`absent`) | Q12 |
| `phoneChange` | un membre change de numéro le 2025-07-14 (`at`), en gardant son IMEI et ses correspondants (`oldMsisdn`, `newMsisdn`, `imei`) | Q10, Q14 |
| `services` | les numéros de service, très connectés (à écarter des voisinages) | toutes |

**Biais à garder en tête** : le changement de numéro simulé garde exactement les mêmes correspondants.
Sur de vraies données, toutes les méthodes feront moins bien : les résultats sur ce jeu sont une borne
haute.

## 4. Refaire l'évaluation de Q10 (résolution d'identité)

```bash
npx tsx bench/fastrp-eval.ts --size medium --pairs 200 --label reprise
```

Ce que fait le banc :
1. charge les appels de `data/medium/` en graphe de contacts non orienté, pondéré par le nombre
   d'appels (IMEI et cellules ignorés) ;
2. tire 200 personnes (au moins 10 correspondants) et renomme leurs appels après une date tirée au
   hasard (10 à 70 % de leurs appels sous le nouveau numéro) : 200 changements de numéro simulés ;
3. pour chaque ancien numéro, classe tous les numéros par ressemblance et note le rang du nouveau ;
4. compare Adamic-Adar (correspondants communs, pondérés par 1 / ln de leur degré) et FastRP (128 et
   256 dimensions, plusieurs réglages) ; classe aussi le changement injecté par le générateur.

Résultat : `bench/results/<date>-fastrp-eval-node-reprise.json`. Mesures : `recallAt1`, `recallAt10`,
`recallAt100` (part des nouveaux numéros classés dans les 1, 10, 100 premiers), `mrr`, `medianRank`, par
part d'appels sous le nouveau numéro (moins de 30 %, 30 % et plus), et `generatorPhoneChangeRank`.

Référence (`bench/results/2026-11-10-fastrp-eval-node.json`, jeu medium, 200 changements) :

| Méthode | Dans les 10 premiers | En tête | Calcul |
|---|---|---|---|
| Adamic-Adar | 95,5 % | 73,5 % | à la demande, par numéro |
| FastRP 128 dimensions | 95,5 % | 72,5 % | 263 ms pour tout le graphe, puis un vecteur rangé par nœud |
| FastRP 256 dimensions | 97,5 % | 75 % | 520 ms |

Conclusion retenue (DESIGN, décision 27) : l'écart ne justifie pas de calculer et ranger un vecteur
par nœud ; `similarNodes` fait Adamic-Adar à la demande.

Vérifier `similarNodes` dans le moteur :

```bash
npx vitest run --project unit tests/unit/similar-nodes.test.ts
npx tsx bench/similar-nodes.ts --size medium --label reprise    # durée : référence médiane 1 ms, 18 ms à froid
```

## 5. Évaluer les autres requêtes (Q9, Q11 à Q14)

Aucun banc n'existe encore. Pour chacune : un banc dans `bench/`, sur le modèle de
`bench/fastrp-eval.ts` (lecture des `ndjson`, calcul, rang de la vérité de terrain), avant tout code
dans `src/`.

| Requête | Méthode candidate (BIGDATA §4.2, §4.4) | Mesure de justesse |
|---|---|---|
| Q9 | k plus proches voisins en espaces *structure* (FastRP sur les contacts) et *présence* (FastRP sur les co-présences lieu × heure), intersectés | part des 7 autres membres dans les k premiers de chaque membre |
| Q11 | intermédiaires partagés : `(A·A) ∘ ¬A`, pondéré par le nombre d'intermédiaires | rang du relais et des paires du réseau parmi les paires non reliées |
| Q12 | autocorrélation ou FFT de la série de co-présence du groupe (heure par heure sur l'année) | le premier pic donne une période de 7 jours, le jeudi, entre 21 h et 23 h UTC |
| Q13 | motifs temporels A → R → B dans un délai Δt (Paranjape, Benson et Leskovec, 2017), sur le graphe trié par date | le relais est le premier intermédiaire des membres ; part des relais temporels retrouvés |
| Q14 | écart au profil propre de l'identifiant (score z sur l'activité et le degré), détection de salves (Kleinberg) | date de rupture trouvée à un jour près du 2025-07-14 |

Pour chaque banc :
- **plusieurs tirages** : rejouer sur au moins une autre graine (`--seed`, section 2) ; un résultat qui
  ne tient que sur une graine ne compte pas ;
- **durée et mémoire** sur le jeu large, et surcoût à l'import si la méthode demande des statistiques
  construites à l'avance ;
- **preuves** : chaque détection doit pouvoir rendre les événements qui la fondent (BIGDATA §4.4,
  règles) ; un score seul ne suffit pas pour un analyste.

## 6. Versionner et décider

- Écrire les résultats dans `bench/results/<date>-<banc>-node[-label].json`, avec la machine et la
  version ; ne jamais citer un chiffre sans son fichier. Ce qui n'est pas mesuré s'écrit « non mesuré ».
- Consigner la conclusion dans DESIGN (une décision numérotée) et mettre à jour ce tableau d'état.
- Critères de passage (BIGDATA §9) :
  - Q9 à Q11 retrouvés : la couche découverte entre dans le moteur ; sinon, elle reste en recherche,
    sans bloquer le reste ;
  - Q12 à Q14 retrouvés, avec un surcoût d'import modéré (seuil à fixer après une première mesure).

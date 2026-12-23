# ZNQuery : voisinage précisé, chemin le plus court, contact commun (v1)

Spécification. Décisions prises avec l'utilisateur le 2026-11-29, après l'étude [gql-neuronedb-v1.md](gql-neuronedb-v1.md) : ZN n'adopte pas la syntaxe GQL, mais ajoute à ZNQuery trois de ses capacités. L'analyste n'est pas un spécialiste des langages de requête.

| Sujet | Décision |
|---|---|
| Capacités | Voisinage précisé, chemin le plus court, contact commun dans le temps. Pas de motifs généraux à plusieurs liens. |
| Graphes | Les deux, graphe de travail et DataLake : même syntaxe, mêmes réponses, aux limites du DataLake près (§5). |
| Saisie | Mode texte. L'éditeur visuel les affiche en lecture seule, comme `WITHIN` aujourd'hui. Aucune nouvelle interface. |
| Résultat | Des ensembles d'éléments et de liens, comme aujourd'hui : filtre du canevas, sélection, table. |

## 1. Voisinage précisé

```
WITHIN 2 HOPS OF tag = "suspect"          non orienté (inchangé)
WITHIN 2 HOPS FROM tag = "suspect"        en suivant le sens des liens, depuis la cible
WITHIN 2 HOPS TO tag = "suspect"          en remontant le sens des liens, vers la cible
WITHIN 2..3 HOPS OF tag = "suspect"       entre 2 et 3 sauts
WITHIN 2 HOPS OF tag = "suspect" VIA (label = "appel")
WITHIN 1 HOPS FROM label = "A" VIA (date >= 2024-03-01 AND date < 2024-04-01)
```

Grammaire : `WITHIN (n | m..n) (HOPS | HOP) (OF | FROM | TO) clause [VIA clause]`.

- **Sauts** : un élément est trouvé si son **plus court** chemin vers la cible, sous les contraintes de sens et de `VIA`, fait entre m et n liens. Un voisin direct n'est pas « à 2 sauts », même par un détour. `n` seul vaut `0..n`, comme aujourd'hui.
- **Sens** :
  - `FROM` : chemins cible → … → élément, chaque lien parcouru dans son sens ;
  - `TO` : chemins élément → … → cible ;
  - un lien du graphe de travail parcourt : `forward` de `fromId` vers `toId`, `backward` de `toId` vers `fromId`, `both` **et `none`** dans les deux sens (un lien sans sens ne contredit aucun sens) ;
  - un lien du DataLake va toujours de `fromId` vers `toId`.
- **`VIA`** : une condition sur les liens parcourus, avec les champs des liens (`label`, `tag`, `date`, propriétés…). Seuls les liens qui la remplissent servent au parcours. Une condition composée se met entre parenthèses.
- **Liens trouvés** : comme aujourd'hui, un lien est trouvé quand ses deux extrémités le sont ; avec `VIA`, il doit en plus la remplir.

## 2. Chemin le plus court

```
PATH BETWEEN label = "A" AND label = "B"                non orienté
PATH FROM label = "A" TO label = "B"                    orienté
PATH BETWEEN tag = "suspect" AND tag = "banque" MAX 6 HOPS
PATH FROM label = "A" TO label = "B" VIA (date >= 2024-03-01)
```

Grammaire : `PATH (BETWEEN clause AND clause | FROM clause TO clause) [MAX n (HOPS | HOP)] [VIA clause]`.

- **Tous les plus courts chemins de chaque paire** (a, b), a dans la première sous-requête, b dans la seconde, a ≠ b : les éléments et les liens qui sont sur au moins l'un d'eux. Rien n'est caché quand plusieurs chemins sont aussi courts, et la réponse ne dépend pas de l'ordre des liens (décision du 2026-11-29). Calcul : un parcours depuis a, jusqu'à ce que tous les b soient atteints, puis la remontée depuis chaque b par les éléments plus proches de a d'un lien.
- **Liens d'un chemin** (graphe de travail) : chaque lien d'un pas qui reste sur un plus court chemin, liens parallèles compris.
- **`MAX`** : 4 sauts par défaut, comme le moteur. Une paire sans chemin de cette longueur au plus ne trouve rien.
- `FROM … TO` suit le sens des liens, comme `WITHIN … FROM`. `BETWEEN … AND` l'ignore.

## 3. Contact commun dans le temps

```
SHARES CONTACT WITH label = "+33600000001" WITHIN 1h
SHARES CONTACT FROM label = "+33600000001" WITHIN 1h     B et A ont appelé x
SHARES CONTACT TO tag = "suspect" WITHIN 30min            x a appelé B et A
tag = "Personne" AND SHARES CONTACT WITH tag = "suspect" WITHIN 2d
```

Grammaire : `SHARES CONTACT (WITH | FROM | TO) clause WITHIN durée`, la durée en `min` (ou `mn`), `h` ou `d`.

- **Trouve** les éléments B qui ont un contact commun x avec un élément A de la sous-requête : un lien A–x et un lien B–x dont les dates sont à au plus la durée l'une de l'autre, avec B ≠ A et B ≠ x.
- **Liens trouvés** (graphe de travail) : les liens A–x et B–x de ces correspondances. Le contact x n'est pas trouvé.
- **Pourquoi** (décision du 2026-11-29) : sous chaque élément trouvé, la liste du DataLake (ligne de détail) et la table des résultats du graphe montrent ses correspondances, les trois plus serrées au plus (`SHARE_MATCHES_KEPT`) : le contact commun, l'élément de départ, les deux dates, leur écart. Calculées avec la requête (`QueryResult.matches`, `useMassQuery().shareMatches`), les mêmes sur les deux graphes (test différentiel).
- **Sens** : `FROM`, les deux liens partent de A et de B (vers x) ; `TO`, ils y arrivent ; `WITH`, peu importe. Un lien `both` ou `none` du graphe de travail vaut dans les deux sens.
- **Date d'un lien** : `date`, à défaut le début de `dateRange`. Un lien sans date ne compte pas.
- **Il faut un lien daté par appel.** Un import par *pivot* crée un seul lien par paire de numéros, sans date (`pivot:A>B` dans `src/services/massImport.ts`, sur le DataLake) : `SHARES CONTACT` n'y trouve rien, et un `VIA` sur une date n'y suit aucun lien. L'import « Chaque ligne crée : un lien » date chaque lien (début de sa période).

## 4. Où c'est calculé

- **Graphe de travail** : par l'évaluateur de ZN, en mémoire (`src/services/query/evaluator.ts`). La traduction vers la base du dossier (`ndb/rows.ts`) ne les sert pas : la requête est alors évaluée en mémoire, comme toute requête que le moteur ne sert pas exactement.
- **DataLake** : résolus avant la requête en ensembles d'ids, comme `WITHIN` aujourd'hui (`ndb/importedRun.ts`), par les primitives de NeuroneDB :
  - voisinage non orienté : `reach`, avec la fenêtre de `VIA`, et pour m..n la différence de deux portées (`reach` à n sauts moins `reach` à m − 1) ;
  - voisinage orienté : parcours niveau par niveau par `entriesOf` (décision 35 de NeuroneDB) ;
  - chemin : deux parcours par `entriesOf`, depuis a puis à rebours depuis b ;
  - contact commun : `entriesOf`, comme le banc du motif E1 ([2026-11-29-motif-e1.md](bench/2026-11-29-motif-e1.md)).

## 5. Limites du DataLake

- **`VIA` n'accepte que des dates** : le moteur ne connaît que la date d'une arête dans ses parcours. Une condition sur une seule période, faite de bornes sur `date` (`>=`, `>`, `<=`, `<`) jointes par `AND`, est servie ; toute autre est refusée avec un message, comme un champ que le DataLake n'a pas.
- Les requêtes d'éléments du DataLake ne trouvent que des éléments : les liens d'un chemin ou d'un contact commun n'y sont pas rendus.
- Une requête de liens du DataLake (`type = "link"`) qui contient `PATH`, `SHARES CONTACT`, ou un `WITHIN` avec un sens, un minimum ou `VIA`, est refusée (« sans objet sur le DataLake »). Un `WITHIN` simple y garde son comportement d'avant.
- Les bornes de `WITHIN` (200 000 éléments atteints au plus) valent pour les trois prédicats. Au-delà, la requête est refusée avec le nombre atteint, comme aujourd'hui.
- `PATH` : au plus 1 000 paires (a, b), sur les deux graphes ; au-delà, rien n'est trouvé et un message le dit (décision du 2026-11-29).
- `SHARES CONTACT` : au plus 1 000 éléments de départ ; au-delà, la requête est refusée avec leur nombre (décision du 2026-11-29).

## 6. Vérifications

- `src/services/query/__tests__/graphPredicates.test.ts` : syntaxe, aller-retour par le texte, évaluation en mémoire (sens `forward`, `backward`, `both`, `none`, distance la plus courte, `VIA`, liens parallèles, dates et périodes).
- `src/services/query/ndb/imported.test.ts` : sur des éléments et des liens datés tirés au hasard, le DataLake (moteur NeuroneDB sous Node) donne la réponse de l'évaluateur de ZN, pour les trois prédicats ; `PATH` avec tous les plus courts chemins.
- `e2e/datalake-query.spec.ts` : les trois prédicats et le refus de `VIA` dans le panneau du DataLake, dans Chromium.

## 7. Mesures (2026-11-29)

**Graphe de travail** (Node, évaluateur de ZN, 10 000 éléments, liens tirés au hasard, 30 éléments « A » et 30 « B », 870 paires) :

| Requête | 15 000 liens | 50 000 liens |
|---|---|---|
| `PATH BETWEEN tag = "A" AND tag = "B"` | 17 ms | 120 ms |
| `PATH FROM tag = "A" TO tag = "B" MAX 6 HOPS` | 17 ms | 504 ms |
| `WITHIN 3 HOPS FROM tag = "A"` | 8 ms | 21 ms |
| `WITHIN 2..3 HOPS OF tag = "A" VIA (date >= 2024-01-10)` | 10 ms | 26 ms |
| `SHARES CONTACT WITH tag = "A" WITHIN 1d` | 9 ms | 11 ms |

Une première version de `PATH`, qui refaisait un parcours complet depuis chaque b, prenait 2 084 et 9 047 ms à 50 000 liens. La remontée par les éléments plus proches de a d'un lien les a ramenés à 120 et 504 ms, mêmes réponses.

**DataLake** (Chromium, appels simulés, 5 000 452 appels, cache de 128 Mio, charge de la machine de 5,3 au départ puis 2,6) :

| Requête | Temps | Trouvés |
|---|---|---|
| `WITHIN 2 HOPS FROM` le plus gros appelant | 335 ms | 34 618 |
| `WITHIN 2 HOPS FROM` un numéro ordinaire | 6 ms | 68 |
| `WITHIN 2..3 HOPS OF` un membre du réseau | 267 ms | 144 722 |
| `PATH BETWEEN` un membre et le relais | 5 ms | 2 |
| `PATH FROM` un numéro ordinaire `TO` un membre | 343 ms, puis 4 ms | 0 |
| `PATH BETWEEN` le plus gros appelant et un appelant de service | 4 678 ms, puis 129 ms | 434 |
| `SHARES CONTACT FROM` 1 000 numéros `WITHIN 1h` | 226 ms | 3 114 |
| `SHARES CONTACT FROM` le plus gros appelant `WITHIN 1h` | 42 ms | 53 |

Le cas lent était `PATH` depuis un nœud très connecté : le parcours partait de a seul et s'élargissait jusqu'à atteindre b (34 618 numéros dès le deuxième niveau). Le parcours depuis les deux bouts, qui élargit à chaque niveau le plus petit côté, le ramène de 4 678 à 129 ms, mêmes éléments trouvés (« puis » : mesure du 2026-11-29 au soir, même banc, charge de 2 à 3,6 ; les autres lignes inchangées à 10 % près).

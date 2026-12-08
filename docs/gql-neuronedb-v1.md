# GQL sur NeuroneDB : étude (v1)

Note d'étude. Elle ne décrit pas du code existant et ne décide rien : les choix sont listés au §8.

Date : 2026-11-29. État du code de référence :
- ZN : branche `docs/gql-neuronedb`, partie de `main` au commit `786b9cba` ;
- NeuroneDB : API lue dans les types du paquet installé (`vendor/neuronedb-0.0.0.tgz`, `node_modules/neuronedb/dist/types/client/index.d.ts`) moteur `e54533f` d'après les messages de commit de ZN ; pour la conception, dépôt `neuronedb` au commit `b3c1356`.

## 1. Question

Peut-on interroger les données d'un dossier en GQL ?

GQL (ISO/IEC 39075:2024) est le langage normalisé des graphes de propriétés, proche de Cypher. Son cœur est `MATCH motif WHERE … RETURN …`. Un motif enchaîne des nœuds et des arêtes, avec des étiquettes, des propriétés, un sens et des quantificateurs (`-[:appel]->{1,3}`). Le résultat est une table : une ligne par façon de lier les variables du motif.

Seule décision prise : étudier avant de construire.

## 2. Contraintes relevées

### 2.1 Deux graphes, deux moteurs d'exécution

| | Graphe de travail | DataLake |
|---|---|---|
| Où il vit | Y.Doc et stores Zustand, recopié dans la base NeuroneDB du dossier (`src/db/neuronedbStorage.ts`) | base NeuroneDB seulement, collections `imported*` (`src/db/importedData.ts`) |
| Taille | ce qu'un analyste pose sur le canevas | jusqu'à des millions de liens |
| ZNQuery actuel | traduit vers la base du dossier, sur ses lignes (`ndb/run.ts`, `ndb/rows.ts`, appelé par `stores/queryStore.ts`), sinon évalué en mémoire (`evaluator.ts`) | `services/massQuery.ts` : par les index quand ils servent la requête, sinon par une lecture bornée relue par l'évaluateur de ZN (`ndb/imported.ts`, `ndb/importedRun.ts`) ; requêtes de liens à part (`ndb/importedLinks.ts`) |
| Nœuds | `Element` : `label`, `tags[]`, `properties[]`, dates, géo | `ImportedElement` : `label`, `kind`, `properties`, `t`, `geo` |
| Arêtes | `Link` : `label`, `tags[]`, `direction`, `date` ou `dateRange` ; collection `links` déclarée sans champ `at` | `ImportedLink` : `type`, `at`, `properties` ; arêtes `{ from: 'fromId', to: 'toId', at: 'at' }` |

Le graphe de travail tient en mémoire : un exécuteur GQL complet y est un problème d'algorithme, pas de moteur. Le DataLake ne tient pas en mémoire : c'est là que la question se pose vraiment.

### 2.2 Position de NeuroneDB

`DESIGN.md` §5, « Requêtes » : **« Une API de composition, pas un langage de requête »**. Un GQL traduit dans ZN respecte ce choix. Un GQL dans le moteur le remet en cause, et le moteur garde aussi le principe « aucune notion métier ». GQL est générique et ne le contredit pas.

Kùzu, base graphe embarquée en Cypher, a été écartée (`DESIGN.md` §3) parce qu'elle dépendait d'un tiers, pas à cause de son langage.

### 2.3 Ce que le moteur sait faire sur un graphe

D'après les signatures du client :

| Primitive | Ce qu'elle rend | Sens | Filtre sur les arêtes |
|---|---|---|---|
| `neighbors(c, id, { depth, window, limit })` | nœuds atteints, sans le départ | ignoré | fenêtre de temps seulement |
| `reach(c, ids, { depth, window })` | nœuds atteints depuis un ensemble, départs compris | ignoré | fenêtre seulement |
| `adjacent(c, ids, { window })` | paires (nœud, voisin), chaque voisin une fois | ignoré | fenêtre seulement |
| `path(c, a, b, { maxDepth, window })` | **un** plus court chemin (nœuds), `maxDepth` 4 par défaut | ignoré | fenêtre seulement |
| `edgesAmong(c, ids, { window })` | ids des arêtes du sous-graphe induit | — | fenêtre seulement |
| `edgesBetween(c, a, b, { window, limit, after })` | `{ id, at }` des arêtes entre deux nœuds, paginées | les deux sens mêlés | fenêtre seulement |
| `contacts(c, id, { window })` | correspondants d'**un** nœud avec `out` et `in` | **oui** | fenêtre seulement |
| `histogram(c, id, { direction })` | comptes par tranche de temps | **oui** | fenêtre seulement |
| `query`, `find`, `getMany` | documents (nœuds ou arêtes) par prédicat, par id | — | tout prédicat, mais hors parcours |

Ce que cela implique pour GQL :
- **Le sens existe dans le moteur.** D'après la décision 17, il est déduit de `docPos` sans changer le format, avec un bit par entrée gardé en mémoire, soit 1,25 Mo pour 5 M d'arêtes. D'après les types, seuls `contacts` et `histogram` l'exposent. La décision 17 dit que `adjacent`, `neighbors` et `path` « restent non orientés […] ; un parcours orienté reste à faire s'il est demandé ». `-[]->` sur plusieurs sauts n'est donc pas servi aujourd'hui.
- **Le type d'une arête n'est pas dans le CSR.** `-[:appel]-` sur un parcours demande de relire les documents des arêtes, ou d'avoir un CSR par type. Aucun des deux n'existe.
- **Les parcours rendent des nœuds, pas des arêtes ni des chemins.** Hors `path` (un seul chemin) et `edgesBetween` (une paire de nœuds), on ne récupère pas les arêtes traversées. Or une variable d'arête (`-[e]-`) est le cas courant en GQL.
- **`reach` calcule une accessibilité par ensemble de nœuds.** Il répond « existe-t-il une marche d'au plus n sauts », pas « énumérer les chemins ». Il ne peut pas appliquer les modes `TRAIL`, `ACYCLIC` ou `SIMPLE`, ni un mode de correspondance qui interdit de reprendre une arête.
- `commonNeighbors` et `coPresence`, cités dans `DESIGN.md` §5, ne sont pas dans les types du client.

### 2.4 Ce que ZNQuery sait déjà faire

Grammaire : `src/services/query/parser.ts`.

- Conditions sur un élément ou un lien, combinées par `AND`, `OR`, `NOT`.
- `WITHIN n HOPS OF <sous-requête>` : les éléments à au plus n liens d'un ensemble, sans tenir compte du sens et sans fenêtre de temps.
  - Sur le graphe de travail, la partie est résolue à part (`ndb/translate.ts`, `ndb/run.ts`), par `reach`.
  - Sur le DataLake, elle est résolue avant la requête par `reach` (`reachOnMass`, `resolveWithins` dans `ndb/importedRun.ts`), au plus 200 000 éléments atteints (`WITHIN_LIMIT`), au-delà de quoi la requête échoue (`WithinTooLarge`).
- Sur un lien, `from.*` et `to.*` : conditions sur ses deux bouts. C'est déjà un motif à un saut, `(a)-[e]-(b)` avec des conditions sur `a`, `e` et `b`. Sur le DataLake, une requête `type = "link"` lit les liens par un index (période, lieu, ou les derniers liens), au plus `LINKS_LIMIT`, puis vérifie le reste dans ZN. La réponse peut alors être partielle (`ndb/importedLinks.ts`).
- `NEAR`, `INSIDE`, avec une marge de temps sur les liens du DataLake.
- **Résultat : deux ensembles d'ids** (`elementIds`, `linkIds`), qui alimentent les filtres et la sélection. Pas de variables, pas de lignes.

## 3. Ce que GQL apporterait que ZNQuery n'a pas

1. **Des variables liées entre plusieurs éléments.** Exemple : `(a)-[e1]->(x)<-[e2]-(b)`, où `x` doit être le même nœud dans les deux arêtes. ZNQuery décrit un ensemble, il ne relie pas deux conditions par un nœud commun.
2. **Des prédicats entre variables.** Exemple : `WHERE abs(e1.at - e2.at) < 1 h`. Une fenêtre de temps fixe (`window`) ne l'exprime pas.
3. **Des chemins comme résultat** : `ANY SHORTEST`, `ALL SHORTEST`, et un chemin nommé `p = …`.
4. **Le sens et le type sur plusieurs sauts** : `-[:virement]->{1,4}`.
5. **Un résultat en table** : `RETURN a.label, x.label, e1.at`, avec `DISTINCT`, et éventuellement `count` et des regroupements.

## 4. Requêtes de référence passées au crible

Les requêtes Q1 à Q7 de `DESIGN.md` §2, plus un cas d'enquête.

| # | Requête | En GQL | Déjà possible en ZNQuery ? | Primitives du moteur |
|---|---|---|---|---|
| Q1 | contacts communs de A et B | `MATCH (a)-[]-(x)-[]-(b) WHERE a.id = 'A' AND b.id = 'B' RETURN DISTINCT x` | presque : `WITHIN 1 HOP OF A AND WITHIN 1 HOP OF B` (plus A et B eux-mêmes s'ils sont reliés) | `adjacent` sur A et sur B, puis intersection |
| Q2 | voisins à 2 et 3 sauts entre deux dates | `-[e WHERE e.at >= t0 AND e.at <= t1]-{2,3}` | en partie : `WITHIN 3 HOPS` donne « au plus 3 », sans fenêtre de temps | `reach` avec `window` donne `{1,3}` (au plus 3 sauts). La borne basse de 2 ne s'obtient pas par différence de deux `reach` : un nœud à 1 saut peut aussi être au bout d'une marche de 2 ou 3 sauts, selon le mode de correspondance |
| Q3 | plus court chemin de A à B | `MATCH p = ANY SHORTEST (a)-[]-{1,4}(b) RETURN p` | non | `path`, non orienté, un seul chemin |
| Q4 | co-présence (espace, temps, graphe) | GQL n'a pas de prédicat spatial normalisé | en partie : `NEAR` et `WITHIN` | hors motif : index de points et d'intervalles |
| Q5 | tout ce qui s'est passé dans une zone pendant un créneau | pas un motif de graphe | oui : `INSIDE` avec marge | index de points |
| Q6 | histogramme d'activité | regroupement possible en GQL, mais `histogram` est l'outil adapté | non | `histogram` |
| Q7 | messages sur le même sujet, voisins à 2 sauts | pas de similarité vectorielle en GQL | non | `similarText` préfiltré par `reach` |
| E1 | A et B ont appelé le même numéro à moins d'une heure d'écart | `MATCH (a)-[e1]->(x)<-[e2]-(b) WHERE … AND abs(e1.at - e2.at) < 3600000 RETURN x, e1, e2` | **non** | voisins communs, puis `edgesBetween(A, x)` et `edgesBetween(B, x)` pour chaque candidat `x`. Ces appels rendent `{ id, at }` sans le sens : il faut relire les arêtes (`getMany`) pour le connaître, ou écarter d'abord les candidats par les comptes `out` de `contacts(A)` et `contacts(B)`. L'écart de temps se vérifie dans ZN |

Lecture :
- Q4 à Q7 sortent du cœur de GQL : espace, agrégat temporel, vecteurs. NeuroneDB les sert déjà par ses primitives.
- Q1 passe presque en ZNQuery, avec `WITHIN`, sur les deux graphes (sur le DataLake, tant qu'au plus 200 000 éléments sont atteints). Q2 ne passe qu'en partie : pas de fenêtre de temps, pas de borne basse.
- **Ce que seul GQL exprime, ce sont Q3 et E1** : un chemin comme résultat, et un prédicat entre deux arêtes reliées par un nœud commun. C'est là que se trouve l'apport réel.
- E1 se calcule avec les primitives actuelles, à condition d'énumérer les candidats dans ZN : un appel `edgesBetween` par paire. **Mesuré** ([docs/bench/2026-11-29-motif-e1.md](bench/2026-11-29-motif-e1.md)) : avec A et B fixés, sur 5 M d'appels, la réponse arrive en 239 ms au plus à froid, identique à celle d'une lecture complète. Le coût tient à deux termes : `contacts` de A et B, qui suit leur nombre de correspondants (30 ms pour 6 400), et environ 2 appels au Worker par candidat gardé (24 candidats : 101 ms en tout). Le jeu garde au plus 24 candidats. **E1 avec B libre** (« qui a appelé le même numéro que A dans l'heure ? ») est mesuré aussi. Les réponses sont justes, mais pour le plus gros appelant du jeu (5 093 numéros appelés), la réponse prend 5 s et 10 284 appels au Worker, autant à chaud qu'à froid, et autant si les appels sont lancés ensemble. Le temps part dans le travail du moteur à chaque appel : aux trois quarts dans `edgesBetween` depuis un nœud très connecté (0,75 ms par appel), une fois par correspondant de A.

## 5. Sous-ensemble de GQL faisable sans toucher au moteur

Traduit dans ZN, appelé sur la base du dossier :
- `MATCH` d'un seul motif **linéaire** (une chaîne, sans cycle), d'au plus quelques nœuds ;
- `WHERE` sur les propriétés d'un nœud ou d'une arête, traduit en requête composée comme ZNQuery le fait déjà ;
- le seul quantificateur `{1,n}` (au plus n sauts), sur une arête sans variable, sans sens et sans autre filtre que la date, avec pour réponse les nœuds atteints : servi par `reach` et `neighbors` avec `window`. Une borne basse supérieure à 1, ou une variable d'arête sous le quantificateur, n'est pas servie ;
- `ANY SHORTEST` entre deux nœuds fixés, servi par `path` ;
- des prédicats entre variables (cas E1), évalués dans ZN sur les candidats ;
- `RETURN` de variables de nœud et d'arête, avec `DISTINCT`.

Restent hors de portée, faute de primitive :
- le sens et le type sur un parcours de plusieurs sauts ;
- les motifs avec cycle (triangle) ou en étoile sur un grand graphe : il faut joindre des tables de liaisons, ce qui n'a pas d'équivalent ;
- `ALL SHORTEST`, `SHORTEST k`, et les modes `TRAIL`, `ACYCLIC`, `SIMPLE` ;
- `OPTIONAL MATCH`, les regroupements autres qu'un comptage, les sous-requêtes ;
- l'écriture (`INSERT`, `SET`, `DELETE`) : hors sujet, le graphe de travail s'écrit par Y.js.

Sur le graphe de travail, en mémoire, ces limites tombent : un exécuteur complet peut s'appuyer sur Graphology. Le travail est alors d'écrire l'analyseur et l'exécuteur, pas de faire évoluer le moteur.

## 6. Ce qu'un GQL complet sur le DataLake demanderait au moteur

Les pistes suivantes ne sont ni conçues ni mesurées :
- **parcours orientés** : exposer dans `neighbors`, `reach` et `adjacent` le sens que la décision 17 connaît déjà ;
- **filtre par type d'arête sur un parcours** : un CSR par valeur d'un champ, comme l'index de points filtré (décision 19), ou une relecture des documents au fil du parcours ;
- **arêtes traversées en sortie** : `adjacent` rendant les ids des arêtes, ou un `expand` qui renvoie (départ, arête, arrivée) ;
- **un exécuteur de motifs dans le Worker**, qui joint des tables de liaisons sans aller-retour. C'est la piste qui revient sur la position « pas de langage de requête » (§2.2).

Le coût d'un exécuteur dans ZN est mesuré sur E1 (§4, [banc](bench/2026-11-29-motif-e1.md)) :
- deux numéros fixés : au plus 51 appels au Worker et 239 ms à froid sur 5 M d'appels ;
- B libre : jusqu'à 10 284 appels au Worker et 5 s pour un gros appelant, autant à chaud qu'à froid, et autant si les appels sont lancés ensemble. Le coût tient au travail du moteur à chaque appel : 3,8 s pour 5 093 `edgesBetween` depuis le même nœud très connecté, 1,4 s pour 5 159 `contacts` par fenêtre. Il grandit avec le DataLake : 394 ms à 1 M d'appels, 5 s à 5 M.

Une traduction dans ZN butait donc sur les primitives à un seul nœud, ou à une seule paire, dès qu'une variable du motif est libre et que le nœud de départ est très connecté. Lancer les appels ensemble ne suffisait pas (mesuré).

**Fait depuis** (2026-11-29, [banc](bench/2026-11-29-motif-e1.md)) :
- NeuroneDB a reçu `entriesOf` (décision 35, fusionnée dans son `main`, commit `57140d7`) : les arêtes de plusieurs nœuds en un appel, avec voisin, date et sens, sans id ; la fenêtre lue par dichotomie ; les requêtes servies dans l'ordre des ids. Les arêtes du grand nœud passent de 3,4 s à 4 ms.
- Le reste du coût était le cache de blocs : une question y lit environ 1 300 blocs distincts, plus que les 1 024 du cache de 64 Mio, qui les relisait sans cesse. ZN ouvre désormais ses bases avec 128 Mio (`src/db/storageSelect.ts`). Le motif entier, pour le plus gros appelant : 0,77 s à froid, 41 ms à chaud, au lieu de 5,2 s.
- Un exécuteur de motifs dans le Worker n'est donc pas nécessaire pour ce motif. Les autres pistes (index sur `fromId`, `contacts` groupé) sont abandonnées.

## 7. Points de la norme à vérifier

Le texte ISO/IEC 39075:2024 est payant. Cette note s'appuie sur des documentations de mise en œuvre (Google Spanner Graph, Microsoft Fabric, selene-db) :
Confirmé par ces sources :
- syntaxe des quantificateurs : `-[:KNOWS]->{1,3}` ;
- modes de chemin : `WALK` par défaut (répétitions permises), `TRAIL` (pas d'arête répétée), `ACYCLIC` (pas de nœud répété), `SIMPLE` (pas de nœud répété, sauf aux extrémités) ;
- sélecteur `ANY SHORTEST`.

De mémoire, à vérifier : les quantificateurs `*` et `+`, les sélecteurs `ALL SHORTEST`, `ANY` et `SHORTEST k`.

Non confirmé :
- **mode de correspondance par défaut : non confirmé.** Fabric indique que son comportement par défaut permet de reprendre une arête et qu'il ne gère pas le mode qui l'interdit (« different edges »). Ce que la norme prévoit par défaut reste à lire dans le texte. Si ce défaut interdit de reprendre une arête, un parcours par ensemble de nœuds comme `reach` ne peut pas l'appliquer.

## 8. Questions ouvertes (à trancher avec l'utilisateur)

1. **GQL ou ZNQuery étendu ?** L'apport réel (§4) tient en deux choses : les variables reliées par un nœud commun (E1) et le chemin comme résultat (Q3). On peut les ajouter à ZNQuery, ou adopter une syntaxe GQL, normalisée mais faite pour des techniciens.
2. **Quel graphe d'abord ?** Le graphe de travail, en mémoire, sans limite du moteur. Ou le DataLake, là où se trouve la valeur mais aussi les limites du §2.3.
3. **Étiquettes.** GQL suppose des étiquettes (`:Personne`) alors que ZN n'impose aucune ontologie. Correspondances possibles : les tags du graphe de travail (plusieurs étiquettes par nœud, comme GQL le permet), `kind` et `type` dans le DataLake, ou pas d'étiquette du tout, seulement des propriétés.
4. **Où exécuter.** Dans ZN, sur les primitives actuelles (§5), ou dans le Worker, ce qui fait évoluer NeuroneDB (§6) et revient sur sa position « pas de langage de requête ».
5. **Forme du résultat.** Aujourd'hui, une requête rend des ensembles d'ids, que les filtres et la sélection affichent. GQL rend des lignes de liaisons. Réduire ces lignes à des ensembles (les nœuds et les arêtes qu'elles touchent) garde les vues actuelles, mais perd l'information « quelle arête va avec quelle autre ».
6. ~~Quelle primitive demander à NeuroneDB ?~~ Tranché le 2026-11-29 : `entriesOf` et un cache de 128 Mio (§6). Le motif E1 avec B libre se traduit dans ZN, en 41 ms à chaud pour le plus gros appelant d'un DataLake de 5 M d'appels.

## Sources

- [Google Cloud, Spanner Graph : « Work with paths »](https://docs.cloud.google.com/spanner/docs/graph/work-with-paths) : modes de chemin, quantificateurs, `ANY SHORTEST`.
- [Microsoft Fabric : conformité GQL](https://learn.microsoft.com/fabric/graph/gql-conformance) : mode de correspondance pris en charge.
- [selene-db-gql, `ast/pattern.rs`](https://docs.rs/crate/selene-db-gql/latest/source/src/ast/pattern.rs) : une mise en œuvre des motifs et des sélecteurs.
- [PuppyGraph : « What Is GQL? »](https://www.puppygraph.com/blog/what-is-gql) : présentation générale, quantificateurs.
- NeuroneDB : `docs/DESIGN.md` §2, §3, §5, décisions 17 et 19, §10.
- ZN : `src/services/query/parser.ts`, `types.ts`, `ndb/run.ts`, `ndb/translate.ts`, `ndb/importedLinks.ts` ; `src/db/importedData.ts` ; `src/types/index.ts`.

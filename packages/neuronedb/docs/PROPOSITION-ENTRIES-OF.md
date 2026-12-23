# Proposition : les arêtes d'un nœud en un appel (`entriesOf`)

Note de conception. Les choix du §4 sont tranchés avec l'utilisateur (2026-11-29). Implémentée (commits `ed3bddc` et `01b8779`) et reprise en décision 35 dans `DESIGN.md`.

Date : 2026-11-29. Code de référence : NeuroneDB `main` au commit `b3c1356` (format 13).

## 1. Besoin

Mesure faite dans ZN : `docs/bench/2026-11-29-motif-e1.md` du dépôt ZN, commit `4ec3a3f7`. Elle sert l'étude d'un langage de motifs à la GQL (`docs/gql-neuronedb-v1.md` du même dépôt).

Le motif mesuré, « qui a appelé le même numéro que A à moins d'une heure ? », en GQL : `(a)-[e1]->(x)<-[e2]-(b) WHERE abs(e1.at - e2.at) <= 1 h`, avec A fixé et B libre. Avec les primitives actuelles, ZN le calcule ainsi :
1. `contacts(A)` : les numéros x appelés par A ;
2. pour chaque x, `edgesBetween(A, x)` : les dates des appels de A vers x ;
3. pour chaque fenêtre de ± une heure autour de ces dates, `contacts(x, { window })` : ceux qui ont appelé x.

Sur les relevés d'appels simulés du jeu `large` (5 000 452 appels, Chromium), les réponses sont justes. Pour le plus gros appelant du jeu (6 606 correspondants, 5 093 numéros appelés), le calcul prend 5,2 s à chaud :

| Étape | Appels au Worker | Temps (série, à chaud) |
|---|---|---|
| 2. `edgesBetween(A, x)`, une page chacun | 5 093 | 3 812 ms (0,75 ms par appel) |
| 3. `contacts(x, { window })` | 5 159 | 1 416 ms (0,27 ms par appel) |

Lancer les appels ensemble (`Promise.all`) ne gagne presque rien : 4,5 à 4,8 s. Le temps part dans le travail du moteur à chaque appel, pas dans l'attente.

## 2. Pourquoi `edgesBetween` coûte ici

Pour ce motif, ZN n'a pas besoin des ids des arêtes, seulement de leur voisin, de leur date et de leur sens. Tout cela est dans la plage de A du CSR, avec le bit de sens (décision 17). `edgesBetween`, lui, rend des ids : pour chaque arête qui part du grand nœud, il cherche son entrée origine dans la plage de ce grand nœud (`edgeOriginsOf`, dichotomie par date, `entriesAtTime`), puis lit `docPos` (`rowsOfEntries`). C'est la limite déjà notée en §10 (décision 34). Ici, elle est payée 5 093 fois depuis le même nœud.

`contacts(A)` lit déjà cette même plage en un appel. Il passe par `eachEdgeOf`, qui rend voisin, date et sens, versions masquées et delta compris, sans relire de document. Mais il ne garde, par correspondant, que le compte et les dates extrêmes.

## 3. Proposition

Une primitive publique qui rend les entrées du CSR d'un ou de plusieurs nœuds (voisin, date, sens), sans les ids des arêtes :

```ts
entriesOf(collection: string, requests: { id: string; window?: TimeWindow }[], opts?: {
  direction?: 'out' | 'in' | 'both';   // 'both' par défaut
  limit?: number;                      // entrées au plus par requête : 10 000 par défaut
}): Promise<{
  nbr: string[];                       // voisin de chaque entrée
  at: (number | null)[];               // date (null : sans date)
  out: Uint8Array;                     // 1 si l'arête part du nœud demandé
  starts: Uint32Array;                 // requête i : entrées starts[i] .. starts[i + 1]
  truncated: Uint8Array;               // 1 si la requête i a dépassé limit
}>
```

- Une requête par nœud, chacune avec sa fenêtre. Les deux étapes du §1 deviennent deux appels au lieu de 10 252 :
  - l'étape 2 devient `entriesOf(c, [{ id: A }], { direction: 'out' })`, puis un regroupement par voisin dans l'hôte ;
  - l'étape 3 devient `entriesOf(c, windows.map(([x, w]) => ({ id: x, window: w })), { direction: 'in' })`.
- Rendu en colonnes, comme `ranges` : pas un objet par entrée à travers le Worker.
- **Pas d'ids d'arêtes.** Ce sont eux qui coûtent (§2). Celui qui en a besoin a déjà `edgesBetween` et `edgesAmong`.
- Exactitude : celle de `contacts`. Le parcours est celui d'`eachEdgeOf` : segments, versions masquées écartées, delta, boucle comptée une fois.
- **Ordre : par date croissante dans chaque requête**, sans date à la fin, par fusion des segments et du delta. `eachEdgeOf` rend aujourd'hui segment par segment, puis le delta : pas dans l'ordre des dates. La fusion est nécessaire pour que la troncature garde les premières entrées par date.

## 4. Choix tranchés (2026-11-29, avec l'utilisateur)

1. **Fenêtre : lecture bornée par dichotomie, pour toutes les primitives qui prennent une fenêtre sur un nœud.** `ranges` copie aujourd'hui toute la plage du nœud (voisins et dates), puis `eachEdgeOf` filtre par date. Or la plage est triée par date (`csr.ts`). Une nouvelle lecture de segment cherche les deux bornes de la fenêtre par dichotomie sur le fichier des dates, comme `entriesAtTime` le fait pour une date, puis ne copie que les entrées entre elles. `contacts` et `histogram` avec fenêtre en profitent aussi, par `eachEdgeOf`. Sans fenêtre, la lecture reste celle de toute la plage. Le saut des versions masquées d'`eachEdgeOf` se fait par (voisin, date) : il reste juste sur une partie de la plage.
2. **Plusieurs requêtes sur le même nœud : une lecture par requête.** Avec la lecture bornée, chaque fenêtre ne lit que sa partie ; le cache de blocs évite de redéchiffrer des blocs proches. Pas de regroupement par nœud.
3. **Limites : une limite par requête et un plafond par appel.**
   - `limit` par requête, 10 000 par défaut. Au-delà, la requête rend ses `limit` premières entrées par date, et `truncated[i] = 1`.
   - Plafond de 1 000 000 d'entrées rendues par appel, toutes requêtes confondues. Au-delà, l'appel est refusé (`INVALID`) : le compte se fait sur les entrées réellement rendues, au fil des requêtes. Un refus sur la somme des `limit`, connue d'avance, aurait rejeté l'étape 3 du §1 elle-même : 5 159 requêtes à 10 000 par défaut font 51 M. L'hôte qui reçoit le refus découpe ses requêtes en lots plus petits.
   - Pas de curseur : sans id, il n'y a pas de clé stable, puisque plusieurs arêtes peuvent avoir même voisin et même date. L'hôte réduit la fenêtre pour lire la suite.
4. **Nom : `entriesOf`.** Il dit qu'on lit les entrées du CSR, pas les arêtes-documents, et évite la confusion avec `edgesAmong` et `edgesBetween`, qui rendent des ids.

Reste à fixer à l'implémentation : le nombre maximal de requêtes par appel. Proposé : 100 000, la limite haute des pages de `query` et de `contacts`.

## 5. Ce qu'on en attend, non mesuré

- Étape 2 : un appel, de l'ordre de `contacts(A)`, qui lit la même plage. Sur ce jeu, deux `contacts` lancés ensemble sur des nœuds de 6 400 à 6 600 correspondants prennent 28 à 30 ms.
- Étape 3 : un appel. Avec la lecture bornée (§4, point 1), son coût suit la somme des entrées de chaque fenêtre, plus une dichotomie par fenêtre, au lieu de la somme des degrés des x.
- À mesurer avec le banc de ZN (`e2e/pattern-bench.spec.ts`, `ZN_PATTERN_BENCH=1`), en ajoutant une variante qui passe par `entriesOf`. Les réponses doivent rester égales à celles de la lecture complète.

## 6. Hors périmètre

- Filtrer par type d'arête pendant le parcours : le CSR n'a pas de type (étude GQL de ZN, §2.3).
- Les parcours orientés de plusieurs sauts (`neighbors`, `reach`, `path` orientés) : un autre besoin, que la décision 17 laisse à faire « s'il est demandé ».
- Un exécuteur de motifs dans le Worker : à reconsidérer seulement si `entriesOf` ne suffit pas.

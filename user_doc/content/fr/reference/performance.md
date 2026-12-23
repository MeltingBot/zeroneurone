---
title: "Limites et performances"
weight: 4
---

# Limites et performances

Ce que ZeroNeurone tient, mesuré, et ce qui ne l'a pas encore été.

{{< hint info >}}
**Conditions de mesure du graphe** : version 2.89.2 de production (ancien stockage, avant NeuroneDB), Chromium, chiffrement désactivé, un poste de développement récent, une mesure par taille. Sur une machine plus modeste, avec le chiffrement ou dans un autre navigateur, comptez plus lent. Ce sont des ordres de grandeur, pas des garanties.
{{< /hint >}}

## Le principe

Le graphe d'un dossier ouvert est chargé **entier en mémoire**. Ce n'est donc pas la place sur le disque qui limite (500 000 propriétés tiennent en moins de 70 Mo), mais la mémoire de l'onglet et le temps d'ouverture.

ZeroNeurone est fait pour un **graphe d'analyse** : quelques milliers à 10 000 éléments, quelques dizaines de propriétés chacun. Les données brutes en masse vont dans le **DataLake** du dossier : elles restent sur le disque, lues par requêtes, jamais chargées en entier. Ses mesures sont dans la section [DataLake](#datalake).

## Mesures

Dossiers fictifs, 1,5 lien par élément, une valeur de propriété sur deux unique (numéros, identifiants), l'autre répétée.

| Dossier | Propriétés au total | Import | Ouverture | Plus long gel à l'ouverture | Mémoire |
|---|---|---|---|---|---|
| 500 éléments × 10 propriétés | 5 000 | 2,4 s | 1,2 s | moins de 0,1 s | 46 Mo |
| 2 000 × 20 | 40 000 | 3,5 s | 1,2 s | 0,2 s | 69 Mo |
| 5 000 × 50 | 250 000 | 9,5 s | 2,6 s | 0,6 s | 185 Mo |
| 10 000 × 50 | 500 000 | 20 s | 3,2 s | 1,2 s | 350 Mo |

- **Ouverture** : de la page rechargée au dossier affiché.
- **Plus long gel** : le plus long moment où l'écran ne répond pas. Sur un gros dossier, c'est la lecture du dossier stocké.
- **Modifier une propriété** ne fige pas l'écran, même à 10 000 × 50.

## Recherche

L'index est reconstruit à chaque ouverture. Sur un gros dossier, il se construit par tranches : l'écran reste utilisable, et la barre d'activité affiche **Indexation de la recherche** jusqu'à la fin (moins d'une seconde à 10 000 × 50).

| Recherche, à 10 000 × 50 | Temps |
|---|---|
| Un mot, exact ou avec faute de frappe | moins de 20 ms |
| Le début d'un identifiant (`+3360…`) | 0,4 s |

Le début d'un identifiant est plus lent quand le dossier contient beaucoup de valeurs uniques : chaque numéro est un mot distinct de l'index. À 40 000 propriétés, c'est 40 ms.

## Matrice

La matrice affiche une colonne par clé de propriété. C'est le **nombre de clés différentes** qui compte, pas le nombre d'éléments.

| Clés différentes | Défilement |
|---|---|
| 50 | fluide |
| 400 | saccadé (une image sur deux en retard, pics à 0,1 s) |

Avec beaucoup de clés, masquez les colonnes inutiles (bouton **Afficher/masquer les colonnes**).

## DataLake

Mesures faites sur la version 3 en développement, sous **Firefox**, base en clair, sur un poste de développement à 16 cœurs. L'import en masse répartit son travail sur plusieurs cœurs : sur une machine qui en a moins, comptez nettement plus long.

| Opération | Volume | Temps |
|---|---|---|
| Import d'un CSV | 500 000 lignes | 42 s |
| Import d'un CSV | 2 millions de lignes | environ 2 min |
| Indexation d'un champ | 5 millions de lignes | environ 27 s |
| Requête « contient » | 5 millions de lignes, 16 454 trouvées | 2,1 s (carte du résultat : 0,6 s) |
| Requête « contient » | 5 millions de lignes, 414 151 trouvées | 3,3 s (carte du résultat : 1,7 s) |

- **Place sur le disque** : environ 440 Mo par million de lignes, davantage avec des index de texte (3,2 Go pour 5 millions de lignes avec un index « contient »).
- **Indexation** : un champ est indexé à la première requête qui en a besoin ; la page du DataLake affiche **Indexation** pendant ce temps.

## Pas encore mesuré

- Avec le **chiffrement** activé.
- Le graphe sur **Firefox** et **Safari** ; le DataLake sur **Chromium** et **Safari**, et ses requêtes au-delà de 5 millions de lignes.
- En **collaboration**, sur un gros dossier.
- Avec beaucoup de **fichiers joints** dont le texte est extrait (il est lu à l'ouverture).

**Voir aussi** : [FAQ — Et les gros dossiers ?]({{< relref "../faq/usage" >}}), [Onglets du canvas]({{< relref "../features/canvas-tabs" >}})

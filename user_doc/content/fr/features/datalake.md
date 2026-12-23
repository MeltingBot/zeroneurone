---
title: "DataLake"
weight: 16
---

# DataLake

Le **DataLake** d'un dossier garde les données importées en masse : un relevé d'appels, un annuaire d'abonnés, des transactions, des centaines de milliers de lignes. Elles restent à part du graphe, sur le disque, et se lisent par recherches et requêtes, sans être chargées en mémoire. Le graphe de travail reste petit : on y copie seulement les lignes utiles à l'analyse.

Une ligne du DataLake est un **élément** (un numéro, un abonné, un compte) ou un **lien** entre deux éléments (un appel, un virement). Les éléments ont un libellé, un tag, des propriétés, et éventuellement une date et une position. Les liens ont un sens, un type et le plus souvent une date.

Le DataLake se remplit par l'[import en masse]({{< relref "../import-export/import" >}}) (réglage **Destination** : *DataLake*). Il n'existe que pour un dossier enregistré dans NeuroneDB (voir [Stockage des données]({{< relref "../reference/data-storage" >}})). Pour un DataLake commun à plusieurs dossiers, voir [DataLakes partagés]({{< relref "referentials" >}}).

{{< hint info >}}
Le DataLake n'est pas partagé avec les collaborateurs : il reste dans ce navigateur. Les copies ajoutées au graphe sont, elles, des éléments du graphe comme les autres, partagés en collaboration.
{{< /hint >}}

Les exemples de cette page utilisent un dossier dont le DataLake contient un annuaire de 21 000 abonnés et un relevé de 28 000 appels et SMS (données fictives).

---

## Ouvrir le DataLake

Le bouton **DataLake**, à droite de la barre d'onglets, apparaît quand le dossier a un DataLake. Quand un DataLake partagé existe, il ouvre un menu : **DataLake du dossier**, puis les DataLakes partagés par leur nom. Un import en masse ouvre le DataLake à la fin de l'écriture.

Quand le DataLake est ouvert, le canevas, la carte, la chronologie et la matrice montrent ses lignes à la place du graphe, et le panneau de droite ouvre l'onglet **DataLake**. **Tous**, ou un onglet du canevas, revient au graphe.

Sur l'accueil, la carte du dossier indique le nombre d'éléments de son DataLake (« 21 000 éléments dans le DataLake »).

---

## Canevas

{{< screenshot "datalake-canvas.webp" "DataLake en disposition Îlots, la fiche d'un numéro ouverte dans le panneau" >}}

La barre d'outils compte les éléments et les liens du DataLake. Le canevas dessine un point par élément, jusqu'à 4 000 points dans la vue ; au-delà, des cases de densité. Les éléments déjà copiés dans le graphe sont mis en évidence.

- **Clic** sur un point : sa fiche s'ouvre dans le panneau.
- **Clic droit** sur un point : **Ouvrir**, **Ajouter au graphe**, **Seulement le tag…**
- **Ctrl+clic** (**Cmd+clic** sur Mac) : ajoute le point à la sélection. La barre d'outils affiche « N sélectionnés », avec l'ajout au graphe et la croix **Désélectionner**.
- **Maj+glisser** : trace un rectangle. Le panneau liste les éléments qu'il contient (**Zone de sélection**), à cocher puis ajouter au graphe.

**Disposition** (sélecteur de la barre d'outils, présent dès que plusieurs dispositions sont possibles) :

| Disposition | Place les éléments | Proposée |
|---|---|---|
| **Grille** | en grille | toujours |
| **Géographique** | selon leur latitude et leur longitude | si des éléments ont une position |
| **Liens** | rapprochés par leurs liens ; les éléments sans lien en bloc à part | si le DataLake a des liens |
| **Îlots** | par groupes d'éléments très liés entre eux (communautés), un groupe à côté de l'autre ; les autres en bloc | si le DataLake a des liens |

Les dispositions **Liens** et **Îlots** se calculent à la demande, avec leur progression et un bouton **Annuler**. Quand le DataLake change ensuite, « Disposition périmée : le DataLake a changé » propose de **Recalculer**.

Le filtre **Tous les tags** limite l'affichage à certains tags (8 au plus). Dans sa liste, chaque tag peut être renommé et changer de couleur.

**Temporel** ouvre le navigateur temporel sur les dates du DataLake, comme le [mode temporel]({{< relref "temporal-mode" >}}) du graphe. Chaque fenêtre montre les éléments datés de cette période et les deux extrémités des liens datés de cette période, 20 000 au plus : au-delà, resserrez la période. Le même navigateur sert à la carte.

---

## Chercher et ouvrir une ligne

Le panneau **DataLake** commence par un champ **Rechercher**.

- Chaque mot cherche le début d'un mot dans le libellé et les champs indexés pour la recherche (`delmas marc` trouve « DELMAS Marc »). Majuscules et accents sont ignorés.
- Un mot égal à une valeur d'un champ qui a peu de valeurs différentes (un opérateur, une technologie, un statut) filtre sur ce champ. Le filtre s'affiche sous le champ (« Filtres : … »).
- Les résultats se rangent en **Éléments** et **Liens**. Ils se cochent, puis **Ajouter au graphe**.

Un clic sur un résultat ouvre sa **fiche** :

- ses champs : source, date, position, propriétés. Un clic sur une valeur cherche dans le DataLake les éléments qui ont cette valeur ; un clic sur la position, ceux à moins de 25 m. La requête s'ouvre dans le panneau **Requête** ;
- **Période** : restreint la fiche à une période (début, fin) ;
- deux histogrammes de ses liens dans le temps : « Partant de … » et « Arrivant à … » ;
- **Liés aux mêmes éléments** : les éléments qui ont des correspondants en commun avec lui, et leur nombre ;
- la table de ses **éléments liés** (200 au plus, « 171 / 171 liés ») : **Lié à**, **Sort.** (liens partant de lui), **Entr.** (liens arrivant), **Types**, **Période** (premier et dernier lien). Un clic sur un en-tête trie la colonne. Le chevron d'une ligne déplie les liens avec cet élément.

Un clic sur un élément lié ouvre sa fiche. Le **Chemin parcouru** garde les fiches ouvertes ; la flèche de retour remonte d'un pas.

---

## Ajouter au graphe

{{< screenshot "datalake-added.webp" "Le numéro de Marc Delmas et trois correspondants copiés dans le graphe, avec leurs liens" >}}

Une ligne s'ajoute au graphe depuis la fiche (**Ajouter au graphe**, ou ses éléments liés cochés : **Ajouter au graphe (élément + N)**), les résultats d'une recherche, une zone de sélection, la sélection du canevas, le menu d'un point, la chronologie, la matrice ou les résultats d'une requête. **Ajouter ce lien seul au graphe** ajoute un lien et ses deux extrémités.

- La copie reprend le libellé, le tag, les propriétés et la position de la ligne.
- Les liens entre les éléments copiés, et avec les éléments déjà dans le graphe, sont copiés aussi : un lien par paire d'éléments, par sens et par type. Sur la capture, 4 éléments ont donné 24 liens (appels et SMS, dans les deux sens).
- Les copies se placent en grille au centre de la vue.
- Chaque copie porte la propriété **DataLake** : l'identifiant de sa ligne. Elle est en lecture seule et reste tant que la ligne est dans le DataLake.
- Une ligne déjà copiée n'est pas copiée deux fois : sa copie est reprise. Les listes la marquent « dans le graphe ».
- Un seul **Ctrl+Z** annule l'ajout.
- 500 éléments au plus par ajout.

Depuis le graphe :

- **Localiser dans le DataLake** (clic droit sur une copie) ouvre le DataLake sur sa ligne.
- **Chercher dans le DataLake** (fiche d'un élément du graphe) cherche son libellé dans le DataLake (8 résultats au plus). **Reprendre cet élément du DataLake** complète l'élément avec la ligne choisie : il prend son libellé et la propriété **DataLake**, ses propriétés gardent leur valeur et celles de la ligne qui lui manquent s'ajoutent.

---

## Carte

{{< screenshot "datalake-map.webp" "Les positions de 21 000 abonnés sur la carte, en cases de densité" >}}

La carte montre les éléments du DataLake qui ont une position, et compte « N dans le DataLake · M dans le graphe ». Comme sur le canevas, un clic ouvre la fiche, un clic droit ouvre le menu, et le filtre de tags limite l'affichage.

- L'option **Densité** dessine une heatmap des positions du DataLake au lieu des points et des cases.
- L'outil **Sélection** › **Sélectionner les lignes du DataLake dans une zone** trace une zone : le panneau compte et liste les éléments qu'elle contient (« Dans la zone : N »).
- Sur le canevas du graphe, le clic droit sur une zone dessinée propose **Données importées dans cette zone** : la carte du DataLake s'ouvre sur cette zone.

---

## Chronologie

{{< screenshot "datalake-timeline.webp" "Chronologie du DataLake resserrée sur quelques heures, avec la liste des appels" >}}

La chronologie compte les éléments et les liens datés du DataLake, en deux histogrammes (« Éléments datés : N », « Liens datés : N »).

- Un clic sur une barre resserre la période sur elle. **Plus tôt**, **Plus tard**, **Élargir la période** et **Toute la période** déplacent la période.
- Quand la période contient 2 000 lignes au plus, la liste s'affiche, par date ; **Éléments** ou **Liens** choisit ce qu'elle liste. Au-delà, un message demande de resserrer la période.
- Un clic sur une ligne de la liste ouvre sa fiche. Les lignes cochées s'ajoutent au graphe ; un lien coché ajoute ses deux extrémités et leurs liens.

Un élément est daté par la colonne choisie comme *Date* à l'import. Si aucun élément n'est daté, la chronologie affiche « Aucune date » et propose **Dater avec** une propriété qui contient des dates, puis **Dater** : les éléments prennent leur date dans cette propriété, sans nouvel import.

---

## Matrice

{{< screenshot "datalake-matrix.webp" "Matrice du DataLake filtrée sur le titulaire, trois lignes cochées" >}}

La matrice liste les éléments du DataLake par pages de 200 lignes : **Nom**, **Type**, **Position**, puis une colonne par propriété, et **Dans le graphe**.

- **Rechercher** cherche des mots dans les libellés et les champs indexés pour la recherche.
- Le champ **Filtrer…** d'une colonne lance une requête sur le DataLake (« Trouvés : 712 ») ; la recherche est alors indisponible.
- Un clic sur le nom ouvre la fiche de la ligne dans le panneau.
- Les lignes cochées s'ajoutent au graphe (**Ajouter au graphe (N)**) ; **Tout cocher** coche 500 lignes au plus. Les lignes déjà copiées sont mises en évidence.
- La matrice du DataLake ne se trie pas.

---

## Requêtes

Le bouton **DataLake** du panneau **Requête** dirige la requête vers le DataLake. Syntaxe et prédicats propres au DataLake : voir [Référence des requêtes]({{< relref "queries/reference" >}}). Sur les éléments trouvés :

- **Ajouter au graphe**, comme depuis une liste ;
- **Regrouper par…** compte les éléments par valeur d'un champ ;
- **Modifier les éléments trouvés** : **Donner une valeur à une propriété**, **Retirer une propriété** ou **Changer le tag**, avec **Aussi dans le graphe** pour reporter la modification sur leurs copies. La modification s'annule par **Ctrl+Z** ;
- **Supprimer du DataLake** supprime les éléments trouvés et leurs liens. C'est irréversible ; leurs copies restent dans le graphe.

---

## Corriger une ligne

{{< screenshot "datalake-edit.webp" "Fiche d'un élément du DataLake en cours de correction" 420 >}}

Le crayon à côté du titre de la fiche (**Modifier**) ouvre ses champs : libellé, tag, source, notes, date, position (ou **Pointer sur la carte**) et propriétés (**Ajouter une propriété**, **Retirer**). **Enregistrer** écrit la correction dans le DataLake.

- **Aussi dans le graphe**, quand la ligne a une copie, reporte la correction sur cette copie.
- Sous un champ corrigé, la fiche garde sa valeur d'origine : « Origine : … · corrigé le … ».
- Une correction s'annule par **Ctrl+Z**.
- Une ligne écrite par un plugin est signalée : le prochain import du plugin remplacera la correction.

---

## Vider le DataLake

L'icône de corbeille en haut du panneau, **Vider le DataLake**, supprime tous ses éléments et liens, après confirmation. C'est irréversible ; le graphe et ses copies restent. Pour supprimer seulement certaines lignes, passez par une requête (**Supprimer du DataLake**).

Avant de supprimer un dossier qui a un DataLake, l'accueil propose de l'exporter (ZIP, ou ZIP chiffré).

---

## Sauvegarde, chiffrement, récupération

- L'export ZIP d'un dossier contient son DataLake. Le DataLake peut aussi s'exporter seul, ou en tables Parquet pour DuckDB, pandas ou Polars : voir [Exporter]({{< relref "../import-export/export" >}}).
- Avec le [chiffrement at-rest]({{< relref "encryption" >}}), le DataLake est chiffré avec le dossier.
- Si les données du DataLake sont illisibles, le panneau l'indique et propose **Tenter de récupérer le DataLake** (voir [Stockage des données]({{< relref "../reference/data-storage" >}})).

---

## Limites

| Quoi | Limite |
|---|---|
| Éléments copiés par ajout au graphe | 500 |
| Points dessinés un par un sur le canevas | 4 000 dans la vue, puis des cases de densité |
| Éléments liés listés dans une fiche | 200 |
| Liste de la chronologie | 2 000 lignes |
| Fenêtre du navigateur temporel | 20 000 éléments |
| Tags affichés à la fois | 8 |
| Pages de la matrice | 200 lignes |

Temps d'import, d'indexation et de requête, place sur le disque : voir [Performance]({{< relref "../reference/performance" >}}).

**Voir aussi** : [Importer]({{< relref "../import-export/import" >}}), [DataLakes partagés]({{< relref "referentials" >}}), [Référence des requêtes]({{< relref "queries/reference" >}})

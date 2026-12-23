---
title: "Vue matrice"
weight: 8
---

# Vue matrice

La matrice affiche les éléments du dossier, ou ses liens, dans un tableau qu'on trie, filtre et modifie comme un tableur.

{{< screenshot "matrix-view.webp" "Tableau des éléments, Marc Delmas sélectionné" >}}

## Ouvrir la matrice

| Méthode | Action |
|---------|--------|
| Touche **4** | Bascule sur la matrice |
| Barre des vues | Bouton **Matrice** |

---

## Éléments et liens

Le choix **Éléments / Liens**, en tête de la barre d'outils, change les lignes du tableau. Chaque tableau garde son tri, ses filtres et ses colonnes quand on passe de l'un à l'autre.

### Tableau des éléments

Une ligne par élément de l'onglet actif, hors éléments masqués, groupes et annotations.

| Colonne | Contenu |
|---------|---------|
| **Nom** | Nom de l'élément |
| **Type** | Premier tag |
| **Conf.** | Confiance (0 à 100 %) ; en [modèle Europol / Amirauté]({{< relref "evaluation" >}}), la colonne devient **Cot.** et affiche la cotation (`B2`) |
| **Source** | Sources de l'élément ; une page web, un document joint ou une extension s'ouvre d'un clic |
| *Propriétés* | Une colonne par propriété utilisée dans le dossier |

Une propriété présente plusieurs fois sur un élément (après une fusion, par exemple) affiche toutes ses valeurs dans la même cellule.

### Tableau des liens

{{< screenshot "matrix-links.webp" "Tableau des liens : 23 liens, triés par libellé" >}}

Une ligne par lien dont les deux extrémités sont affichées. Colonnes : **Libellé**, **De**, **Vers**, **Date début**, **Date fin**, **Sens**, puis Type, Conf., Source et une colonne par propriété des liens.

Le libellé, le type, la confiance, la source et les propriétés se modifient comme pour les éléments ; les extrémités, les dates et le sens se modifient sur le canvas. La requête depuis une cellule et **Toutes les vues** ne portent que sur les éléments.

### Lignes grisées et sélection

Une ligne est grisée quand l'élément l'est dans les autres vues (filtre, requête, focus) ; un lien l'est quand une de ses extrémités l'est. La sélection est partagée avec le canvas, la carte et la timeline.

---

## Trier et filtrer

{{< screenshot "matrix-filter.webp" "Filtre « Personne » sur la colonne Type : 4 éléments sur 19" 1020 >}}

- **Trier** : clic sur l'en-tête, un second clic inverse l'ordre. Le tri suit la vraie valeur : les nombres par valeur, les dates dans l'ordre chronologique, le reste comme du texte.
- **Filtrer** : tapez dans la ligne **Filtrer...** sous les en-têtes. Le filtre cherche le texte tel qu'il est affiché, n'importe où dans la cellule et sans tenir compte de la casse. Plusieurs filtres se cumulent (toutes les conditions à la fois).
- Le compteur de la barre d'outils donne les lignes retenues sur le total (« 4/19 éléments ») et le nombre de propriétés.

### Appliquer les filtres aux autres vues

Les filtres de colonnes ne valent que pour la matrice. Le bouton **Toutes les vues**, affiché dès qu'un filtre est rempli, les transforme en [requête ZNQuery]({{< relref "queries" >}}) appliquée en filtre : le canvas, la carte, la timeline et les [suggestions de liens]({{< relref "link-suggestions" >}}) gardent alors les mêmes éléments. La requête passe en sortie canvas si elle était réglée sur une autre sortie.

- Un filtre « flagra » sur la colonne *Type d'enquête* devient `"Type d'enquête" CONTAINS "flagra"`, sans tenir compte de la casse.
- Si une requête filtre déjà les vues, les filtres de colonnes s'y ajoutent (`AND`).
- Les filtres de colonnes restent en place ; le bouton est grisé tant que la requête les contient.
- Une colonne sans requête équivalente bloque le bouton (son infobulle la nomme) : confiance ou cotation, propriété date ou oui/non, filtre sur « — », propriété portant le nom d'un champ réservé (`source`, `date`…).
- Sur la colonne *Type*, la requête cherche dans tous les tags de l'élément, pas seulement le premier.

Pour garder aussi ce qui est relié aux éléments trouvés, modifiez ensuite la requête : `WITHIN 2 HOPS OF ("Type d'enquête" CONTAINS "flagra")`.

---

## Colonnes

{{< screenshot "matrix-columns.webp" "Afficher ou masquer les colonnes" 540 >}}

| Geste | Effet |
|-------|-------|
| Bouton **Afficher/masquer les colonnes** | Une case par colonne, plus **Tout / Aucun** |
| Glisser la poignée (⠿) d'un en-tête | Change l'ordre des colonnes |
| Glisser le bord droit d'un en-tête | Change la largeur (48 px au moins) |
| Épingle de la colonne **Nom** | La colonne Nom (Libellé pour les liens) est figée par défaut : elle reste visible au défilement horizontal. **Libérer la colonne** la détache, **Figer la colonne** la refige |

Le bouton **Réinitialiser la vue** (flèche circulaire) remet le tri par nom, toutes les colonnes dans leur ordre d'origine, les largeurs, la colonne figée, et vide les filtres.

---

## Menu contextuel

{{< screenshot "matrix-context.webp" "Clic droit sur une cellule" 510 >}}

Clic droit sur une cellule :

| Entrée | Effet |
|--------|-------|
| **Requête sur cette valeur** | Écrit et lance la [requête ZNQuery]({{< relref "queries" >}}) `colonne = "valeur"` (valeur exacte, sans tenir compte de la casse), appliquée à toutes les vues, et ouvre son panneau. Absente sur une cellule vide et sur les colonnes sans requête équivalente |
| **Copier la cellule** | Le texte de la cellule |
| **Copier la ligne** | Toute la ligne, en texte tabulé |
| **Copier la sélection (N)** | Les lignes sélectionnées, en-têtes compris (quand plusieurs lignes sont sélectionnées) |

---

## Modifier dans le tableau

**Double-cliquez** sur une cellule pour la modifier.

| Touche | Effet |
|--------|-------|
| **Entrée** | Enregistre |
| **Échap** | Annule |
| **Tab** / **Maj+Tab** | Enregistre et passe à la colonne suivante / précédente (s'arrête à la dernière) |
| **↑ / ↓** | Enregistre et passe à la ligne au-dessus / en dessous |
| Clic ailleurs | Enregistre |

Les valeurs sont lues selon le type de la propriété :

- **Nombre** : la virgule est acceptée (`12,5`).
- **Oui/non** : `oui`, `vrai`, `yes`, `true`, `1` ou `✓` donnent oui ; tout le reste donne non.
- **Date** : `AAAA-MM-JJ` ; **date et heure** : `AAAA-MM-JJ HH:mm`, dans le fuseau de la source. Un fuseau écrit dans le texte (`Z`, `+02:00`) est respecté. Voir [Dates et fuseaux horaires]({{< relref "dates-timezones" >}}).
- **Confiance** : arrondie à la dizaine (`73` devient 70). En modèle Europol, tapez la cotation : `B2`, `b 2`, `B-` ou `-2` ; vide l'efface.
- Une valeur illisible pour le type est ignorée : la cellule garde son ancienne valeur.

La colonne **Source** s'édite dans une zone de plusieurs lignes, une source par ligne : **Entrée** ajoute une ligne, **Ctrl+Entrée** enregistre.

Toutes les modifications s'annulent par **Ctrl+Z** et se refont par **Ctrl+Maj+Z** ou **Ctrl+Y**, comme dans les autres vues.

{{< hint info >}}
En mode anonyme, les noms et les valeurs sont caviardés et la modification est désactivée. La colonne de confiance reste lisible.
{{< /hint >}}

---

## Sélection de lignes

| Action | Effet |
|--------|-------|
| **Clic** | Sélectionne la ligne |
| **Ctrl+clic** | Ajoute ou retire la ligne |
| **Maj+clic** | Sélectionne la plage depuis le dernier clic |
| **Ctrl+C** | Copie les lignes sélectionnées en texte tabulé, en-têtes compris |

---

## Export

{{< screenshot "matrix-export.webp" "Les trois exports de la matrice" 730 >}}

L'icône d'export de la barre d'outils propose :

- **CSV (ce tableau)** : le tableau affiché, éléments ou liens. Nom du fichier : `nom-dossier_matrice_jjMMaaaaHHmmss.csv` (`_matrice-liens_` pour les liens), en UTF-8 avec BOM pour Excel.
- **Classeur XLSX** (Excel) ou **Classeur ODS** (LibreOffice Calc) : un fichier `nom-dossier_matrice_<horodatage>` de deux feuilles, **Éléments** et **Liens**. Les nombres y sont des nombres et les dates des dates (heure affichée, sans fuseau), pour trier et calculer dans le tableur. En XLSX, la ligne d'en-tête est figée et filtrable.

Chaque export respecte la visibilité des colonnes, le tri et les filtres de son tableau. Un tableau des liens jamais ouvert est exporté avec toutes ses colonnes, sans filtre. Une propriété cotée est suivie d'une colonne « *propriété* (cotation) ».

---

## Barre d'outils

| Contrôle | Fonction |
|----------|----------|
| **Éléments / Liens** | Choisir les lignes du tableau |
| Compteur | Lignes retenues / total, nombre de propriétés |
| Colonnes | Afficher ou masquer les colonnes |
| Export | CSV du tableau, ou classeur XLSX / ODS des deux tableaux |
| **Toutes les vues** | Appliquer les filtres de colonnes aux autres vues |
| Réinitialiser la vue | Tri, colonnes et filtres par défaut |
| Annuler / Refaire | Dernière modification |
| Mode anonyme (œil) | Caviarder noms et valeurs |

---

## Matrice du DataLake

En mode DataLake (bouton **DataLake** de la barre des onglets), la vue Matrice liste les éléments importés par pages de 200 lignes, avec recherche, filtres par requête et ajout au graphe. Voir [DataLake › Matrice]({{< relref "datalake#matrice" >}}).

---

**Voir aussi** : [Éléments et liens]({{< relref "elements-links" >}}) | [Filtres et vues]({{< relref "filters-views" >}}) | [Requêtes]({{< relref "queries" >}})

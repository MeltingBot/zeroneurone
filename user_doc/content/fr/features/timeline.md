---
title: "Timeline"
weight: 6
---

# Timeline

Visualisez la dimension temporelle de vos données avec la vue chronologique.


{{< screenshot "timeline-view.webp" "Timeline en mode dispersion" >}}

## Activer la timeline

| Méthode | Action |
|---------|--------|
| Touche **4** | Mode timeline |
| Bouton vue | Clic sur l'icône timeline |

---

## Éléments sur la timeline

### Éléments avec date

Les éléments ayant une **date** apparaissent sur la timeline :

- **Point** : date unique
- Position horizontale = moment dans le temps

Les propriétés date des éléments apparaissent aussi. Dans le panneau **Filtres** → **Propriétés date**, décochez celles qui ne doivent pas compter (la date de naissance, par exemple), et déclarez deux propriétés comme une **période** (« Début des faits → Fin des faits ») : l'élément s'affiche alors comme une barre de l'une à l'autre. Voir [Filtres et vues]({{< relref "filters-views" >}}).


### Liens avec période

Les liens ayant une **période** (date début/fin) apparaissent comme des **barres** :

- Longueur = durée
- Position = période couverte

### Libellés

Quand une barre est trop courte, la vignette et le libellé s'affichent juste après. Les événements ponctuels ont leur libellé à droite.

Au survol, une infobulle affiche les dates. Une heure saisie dans un autre fuseau est suivie de l'heure d'origine : `02:12 (03:12 Beirut)`. Voir [Dates et fuseaux horaires]({{< relref "dates-timezones" >}}).


---

## Modes d'affichage

La timeline propose deux modes via le toggle dans la barre d'outils :

### Mode Dispersion (par défaut)

Chaque élément occupe sa propre ligne. Adapté pour une vue d'ensemble de la chronologie.

| Contrôle | Fonction |
|----------|----------|
| **Ancien/Récent** | Inverser l'ordre vertical |
| **Activité** | Histogramme de répartition par heure, jour ou mois (voir [Histogramme d'activité](#histogramme-dactivité)) |
| **Causalité** | Signale les événements précédés ou suivis de près par un événement d'un élément lié (compteur) ; cliquer sur un événement affiche ses causes et conséquences potentielles, Échap pour revenir |

### Mode Couloirs (swimlanes)

Les éléments sont regroupés en **bandes horizontales** par critère. Permet une lecture analytique "qui fait quoi quand" et la comparaison entre catégories.

#### Critères de groupement

| Critère | Description |
|---------|-------------|
| **Tag** | Un couloir par tag (un élément avec plusieurs tags apparaît dans chaque couloir correspondant) |
| **Source** | Un couloir par source |
| **Propriété** | Un couloir par valeur distincte d'une propriété |
| **Élément** | Un couloir par élément ; une relation datée apparaît dans le couloir de ses deux extrémités |

Seuls les critères ayant au moins 2 valeurs distinctes sont proposés (le critère Élément est toujours proposé).

#### Choisir les couloirs

En groupement par élément, le sélecteur **Couloirs** choisit les tags des éléments qui ont un couloir (par exemple « Personne »). Un élément daté relié à l'un d'eux s'affiche dans son couloir : une réunion reliée à trois personnes apparaît dans les trois couloirs, au même instant, et la rencontre se lit d'un coup d'œil.

{{< screenshot "timeline-element-lanes.webp" "Couloirs par élément : la réunion apparaît chez les trois personnes reliées" >}}

- Les dates propres d'un élément de ces tags restent dans son couloir.
- Une relation datée s'affiche dans le couloir de ses extrémités qui en ont un.
- Ce qui n'est relié à aucun de ces éléments va dans un dernier couloir **Autres**.
- Sans tag coché, chaque élément daté a son propre couloir.
- Les couloirs qui partagent des éléments sont placés côte à côte : une réunion forme une colonne continue. Le glisser-déposer reste possible.

#### Filtrage des tags

En groupement par tag, un sélecteur permet de choisir quels tags afficher :

- **Tous** : tous les tags visibles (par défaut)
- **Sélection** : cocher/décocher les tags individuellement
- **Aucun** : décocher "Tous" pour tout masquer

#### Réorganiser les couloirs

Chaque couloir a une **poignée de glissement** (icône ⠿) à gauche du label, visible au survol. Glissez-déposez pour réordonner les couloirs.

L'ordre personnalisé est enregistré pour chaque dossier et chaque critère de groupement, dans ce navigateur : on le retrouve en revenant au même critère ou en rouvrant le dossier. Le bouton **Réinitialiser l'ordre** (icône ⇅), visible dans la barre une fois les couloirs déplacés, revient à l'ordre du critère.

#### Replier les couloirs

Cliquez sur le **chevron** (▶/▼) à gauche du label pour replier/déplier un couloir. Un couloir replié affiche une barre fine avec le nom et le nombre d'éléments.

---

## Navigation

### Zoom temporel

| Action | Résultat |
|--------|----------|
| **Molette** | Zoom sur l'échelle de temps |
| **Ctrl+molette** | Zoom fin |

### Échelles de temps

Le zoom ajuste automatiquement l'échelle :

| Niveau | Affichage |
|--------|-----------|
| Années | Décennies, années |
| Mois | Années, mois |
| Semaines | Mois, semaines |
| Jours | Semaines, jours |


### Défilement

| Action | Résultat |
|--------|----------|
| **Glisser** | Déplacer dans le temps |
| **Clic axe** | Centrer sur cette date |

### Raccourcis de zoom

| Bouton | Résultat |
|--------|----------|
| **Auj.** | Centrer sur la date du jour |
| **Tout** | Ajuster le zoom pour voir tous les éléments |
| **Préréglages** | Siècle, Décennie, Année, Mois, Semaine, Jour, Heure |

---

## Interactions

### Sélection

| Action | Résultat |
|--------|----------|
| **Clic** | Sélectionne l'élément/lien et ouvre son détail dans le panneau |
| **Ctrl+clic** | Ajoute à la sélection |

La sélection est synchronisée avec le canvas : sélectionner sur la timeline sélectionne sur le canvas, et inversement.

Si la sélection a changé dans une autre vue, la timeline défile jusqu'à la date et la ligne de l'élément sélectionné à votre retour. Une sélection inchangée conserve votre position.

---

## Barre de densité

Une barre heatmap sous l'axe temporel montre la concentration des événements d'un coup d'oeil.

### Affichage

Cliquez sur le bouton **Densité** dans la barre d'outils pour afficher ou masquer la barre.

### Lecture

| Visuel | Signification |
|--------|---------------|
| **Cellule foncée** | Forte concentration d'événements |
| **Cellule claire** | Peu d'événements |
| **Cellule vide** | Aucun événement sur cette période |

La taille des intervalles s'adapte automatiquement au niveau de zoom (7 jours, 14 jours, 1 mois, 3 mois ou 1 an).

### Interaction

**Cliquez** sur une cellule pour activer le filtre temporel sur cette période.

---

## Histogramme d'activité

Le bouton **Activité** affiche, au-dessus de la timeline, la répartition des événements par **heure** de la journée, **jour** de la semaine ou **mois** de l'année. Il fait ressortir les habitudes : horaires d'appels, jours de connexion, saisonnalité.

- Le comptage porte sur les événements affichés (filtre temporel compris), en heure locale.
- Une date trop imprécise pour le découpage n'est pas comptée : une date sans heure en mode **Heure**, une date au mois près en mode **Jour**. Leur nombre est indiqué sous le sélecteur.
- **Cliquez** sur une barre pour mettre en évidence les événements correspondants ; les autres sont estompés. Un second clic annule.

---

## Filtre temporel

Le filtre temporel permet de restreindre l'affichage à une période spécifique.

### Activer le filtre

Cliquez sur le bouton **Filtre** dans la barre d'outils pour afficher le slider de dates.

### Contrôles du filtre

| Élément | Fonction |
|---------|----------|
| **Curseurs** | Glissez pour définir début/fin de période |
| **Zone centrale** | Glissez pour déplacer toute la fenêtre |
| **Champs date** | Saisissez des dates précises |
| **Play/Pause** | Animation automatique dans le temps |
| **Avance/Recul** | Décalage manuel de 30 jours |
| **X** | Effacer le filtre |

### Animation temporelle

Le bouton **Play** anime la fenêtre de filtre à travers le temps :
- Conserve la durée de la fenêtre sélectionnée
- Avance d'un jour toutes les 100ms
- S'arrête automatiquement en fin de timeline

### Indicateur

Quand un filtre est actif, le compteur affiche "X / Y événements" pour indiquer combien d'éléments sont visibles sur le total.


---

## Cas d'usage

| Scénario | Utilisation |
|----------|-------------|
| **Chronologie du dossier** | Visualiser la séquence des événements |
| **Durée des relations** | Voir quand des liens existent |
| **Patterns temporels** | Identifier des périodes d'activité |
| **Analyse par acteur** | Couloirs par tag pour comparer l'activité de chaque catégorie |
| **Comparaison de sources** | Couloirs par source pour évaluer la couverture temporelle |
| **Présentation** | Raconter une histoire dans le temps |

---

## Export

L'icône d'export de la barre d'outils propose trois formats :

| Choix | Résultat |
|-------|----------|
| **Exporter en CSV** | Les événements de la timeline, un par ligne (dates, type, libellé, couleur) |
| **SVG — plage visible** | La timeline dessinée telle qu'à l'écran, sur la période affichée |
| **SVG — toute la période** | La timeline du premier au dernier événement, sur au moins 1 600 px de large |

Le filtre temporel est respecté : seuls les événements visibles sont exportés. Le SVG reprend le mode affiché (dispersion ou couloirs), l'ordre des couloirs et ceux qui sont repliés, toutes les lignes et tous les couloirs (pas seulement ceux à l'écran). C'est un dessin vectoriel, net à l'impression et modifiable dans Inkscape ou Illustrator. Les vignettes y sont dessinées en forme et initiale, sans les images. En mode anonyme, aucun libellé, initiale ni nom de couloir n'est écrit (à l'écran non plus).

Un événement sans date de fin court jusqu'à aujourd'hui : il apparaît donc dans toute plage postérieure à son début.

---

**Voir aussi** : [Mode temporel]({{< relref "temporal-mode" >}}) | [Vue carte]({{< relref "map-view" >}}) | [Fichiers joints]({{< relref "attachments" >}})

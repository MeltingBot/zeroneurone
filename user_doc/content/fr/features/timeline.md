---
title: "Timeline"
weight: 6
---

# Timeline

La timeline range dans le temps tout ce qui est daté dans le dossier : événements des éléments, relations datées, propriétés de date.

{{< screenshot "timeline-view.webp" "Timeline en mode dispersion, la réunion sélectionnée" >}}

## Ouvrir la timeline

| Méthode | Action |
|---------|--------|
| Touche **3** | Bascule sur la timeline |
| Barre des vues | Bouton **Timeline** |

Si le dossier ne contient aucune date, la vue affiche « Aucune donnée temporelle ».

Les réglages de la timeline (mode, groupement, couloirs, boutons Densité, Activité, Causalités, Ajouts, Positions) sont conservés quand on passe d'une vue à l'autre, puis remis à zéro à la fermeture du dossier. Les [vues sauvegardées]({{< relref "filters-views" >}}) ne les enregistrent pas.

---

## Ce qui apparaît

| Source | Dessin |
|--------|--------|
| **Événement d'un élément** (section *Événements* de la fiche) | Barre du début à la fin ; sans fin, la barre court jusqu'à aujourd'hui (fait en cours) |
| **Relation avec période** (début, et fin éventuelle) | Barre ; sans fin, jusqu'à aujourd'hui |
| **Relation avec une date seule** | Point |
| **Propriété de date** d'un élément | Point, ou barre si deux propriétés forment une période |

Une fin saisie couvre toute sa précision : une fin « 2021 » va jusqu'au 31 décembre 2021.

Pour les propriétés de date, le panneau **Filtres** → **Propriétés date** permet de décocher celles qui ne doivent pas compter (une date de naissance, par exemple) et de déclarer deux propriétés comme une **période** (« Début des faits → Fin des faits ») : l'élément s'affiche alors en barre de l'une à l'autre. Voir [Filtres et vues]({{< relref "filters-views" >}}).

### Libellés et infobulles

Chaque ligne porte une vignette (forme, couleur et initiale de l'élément) et un libellé. Une relation s'écrit `Origine → libellé → Cible`, un événement `Élément: événement`. Quand une barre est trop courte, la vignette et le libellé s'affichent juste après.

Au survol, une infobulle donne les dates et les propriétés de l'événement. Une heure saisie dans un autre fuseau est suivie de l'heure d'origine : `02:12 (03:12 Beirut)`. Voir [Dates et fuseaux horaires]({{< relref "dates-timezones" >}}).

Un trait vertical marque la date du jour. Une pastille sur une ligne compte ses commentaires non résolus ; le bouton bulle de la barre d'outils masque ou affiche ces pastilles.

### Positions GPS

Les points de localisation d'un appareil (une trace importée) sont des événements comme les autres, souvent par milliers. Quand le dossier en contient, le bouton **Positions** apparaît : en le désactivant, on les retire de la timeline sans les retirer de la carte.

### Ajouts

Le bouton **Ajouts** remplace la chronologie des faits par celle du dossier : chaque élément et chaque lien est placé à sa date d'ajout. Utile pour relire l'ordre dans lequel l'enquête s'est construite. Dans ce mode, les causalités ne sont pas proposées.

---

## Mode Dispersion

Le mode par défaut : une ligne par élément daté, triées dans le temps.

| Contrôle | Effet |
|----------|-------|
| **Ancien ↑ / Récent ↑** | Les plus anciens en haut, ou les plus récents |
| **Causalités** | Relie les événements proches dans le temps d'éléments liés (voir plus bas) |

### Causalités

Le bouton **Causalités** cherche, pour chaque événement, l'événement le plus proche qui le précède chez chaque élément relié. Les préréglages **30j**, **90j**, **1an** (par défaut) et **5ans** fixent l'écart maximal entre les deux.

- Une pastille sur l'événement compte ses causes et conséquences potentielles.
- Un clic sur l'événement affiche les flèches et estompe le reste. **Échap** revient à la vue complète.
- La couleur de la flèche dit l'écart : vert jusqu'à 30 jours, orange jusqu'à 180 jours, rouge au-delà.
- Le calcul ne se fait que lorsque 500 lignes au plus sont visibles : zoomez ou filtrez sur une grosse timeline.

{{< hint warning >}}
Une causalité *potentielle* n'est qu'une proximité dans le temps entre deux éléments reliés. C'est une piste à vérifier, pas une conclusion.
{{< /hint >}}

---

## Mode Couloirs

Les lignes sont regroupées en **bandes horizontales**, une par valeur du critère choisi dans **Grouper par**. Lecture « qui fait quoi, quand ».

| Critère | Un couloir par… |
|---------|-----------------|
| **Tag** | tag ; un élément à plusieurs tags apparaît dans chacun. Les éléments sans tag vont dans « Sans tag » |
| **Source** | source ; les autres dans « Sans source » |
| **Propriété** | valeur d'une propriété ; les autres dans « Non renseigné » |
| **Élément** | élément (voir plus bas) |

Un critère n'est proposé que s'il donne au moins deux couloirs ; **Élément** l'est toujours.

En couloirs, les relations sont masquées par défaut. Le bouton **Liens** (« Afficher les durées des liens ») les ajoute.

### Couloirs par élément

Chaque élément daté, ou au bout d'une relation datée, a son couloir. Le sélecteur **Couloirs** (« N/M tags ») limite les couloirs aux éléments de certains tags :

{{< screenshot "timeline-lane-tags.webp" "Couloirs réservés aux comptes et aux sociétés" 760 >}}

- Les dates propres d'un de ces éléments restent dans son couloir.
- Un élément daté relié à l'un d'eux s'affiche dans son couloir : une réunion reliée à trois personnes apparaît dans les trois couloirs, au même instant.
- Une relation datée s'affiche dans le couloir de chacune de ses extrémités qui en a un.
- Le reste va dans un dernier couloir **Autres**.
- Sans tag coché, chaque élément a son propre couloir.

{{< screenshot "timeline-element-lanes.webp" "Couloirs par élément, liens affichés : chaque transfert daté entre deux comptes apparaît dans le couloir de l'un et de l'autre, la réunion chez Horizon Holding" >}}

Les couloirs qui partagent des lignes sont placés côte à côte, pour qu'un même fait forme une colonne continue.

### Filtrer les tags

En groupement par tag, le sélecteur « N/M tags » choisit les couloirs affichés ; **Tous les tags** revient à l'ensemble.

### Réorganiser et replier

- Chaque couloir a une poignée (⠿) à gauche de son nom, visible au survol : glissez-déposez pour réordonner. L'ordre est enregistré pour chaque dossier et chaque critère, dans ce navigateur. Le bouton **Réinitialiser l'ordre** (⇅) apparaît une fois un couloir déplacé.
- Le chevron (▶/▼) replie un couloir en une barre fine avec son nom et son nombre de lignes. Les couloirs repliés ne sont pas mémorisés.

---

## Navigation

| Action | Effet |
|--------|-------|
| **Molette** | Défilement vertical |
| **Ctrl+molette** (ou Cmd) | Zoom autour du pointeur |
| **Glisser** le fond | Déplacement dans le temps |
| **Zoomer / Dézoomer** (loupes) | Zoom par paliers |
| **Préréglages** | Siècle, 10 ans, 1 an, 6 mois, 1 mois, 1 sem., 6h, 1h, 15 min, 1 min |
| **Auj.** | Centre sur aujourd'hui |
| **Tout** | Ajuste le zoom pour voir toutes les lignes |

L'axe adapte sa graduation au zoom, du siècle à la minute.

### Sélection

Un clic sur une ligne sélectionne l'élément ou la relation et ouvre sa fiche dans le panneau latéral. La sélection est partagée avec les autres vues.

En revenant sur la timeline après avoir changé la sélection ailleurs (canvas, carte, recherche **Ctrl+K**), elle défile jusqu'à la date et la ligne de l'élément sélectionné. Une sélection inchangée conserve votre position.

---

## Barre de densité

Sous l'axe, une bande colorée montre où se concentrent les événements : plus la case est foncée, plus la période est chargée. Elle est affichée par défaut ; le bouton **Densité** la masque.

La taille des cases suit le zoom : 7 jours, 14 jours, 1 mois, 3 mois, 1 an, 10 ans ou un siècle. Un **clic** sur une case active le filtre temporel sur cette période.

---

## Histogramme d'activité

{{< screenshot "timeline-activity.webp" "Histogramme par heure ; trois dates sans heure ne sont pas comptées" >}}

Le bouton **Activité** affiche au-dessus de la timeline la répartition des événements par **Heure** de la journée, **Jour** de la semaine ou **Mois** de l'année : horaires d'appels, jours de connexion, saisonnalité.

- Le comptage porte sur les lignes affichées (filtre temporel compris), en heure locale.
- Une date trop imprécise pour le découpage n'est pas comptée : une date sans heure en mode Heure, une date au mois près en mode Jour. Leur nombre s'affiche sous le sélecteur (« Sans heure : 3 »).
- Un clic sur une barre met en évidence les événements correspondants et estompe les autres ; un second clic annule.

---

## Filtre temporel

{{< screenshot "timeline-filter.webp" "Période restreinte du 1er mars au 15 avril 2024" >}}

Le bouton **Filtre** affiche la barre **Période** : seules les lignes qui **commencent** dans la période restent affichées.

| Contrôle | Effet |
|----------|-------|
| **Poignées** | Début et fin de la période |
| **Zone entre les poignées** | Glisser pour déplacer toute la période |
| **Champs de date** | Dates précises |
| **⏮ / ⏭** | Reculer d'un mois / Avancer d'un mois |
| **▶** | Animer la période |
| **✕** | Effacer le filtre |

L'animation garde la durée de la période et l'avance d'un jour tous les dixièmes de seconde, jusqu'à la fin de la timeline.

Ce filtre ne vaut que pour la timeline. Pour faire défiler le temps sur le canvas ou la carte, voir le [Mode temporel]({{< relref "temporal-mode" >}}).

---

## Export

L'icône d'export de la barre d'outils propose trois formats :

| Choix | Résultat |
|-------|----------|
| **Exporter en CSV** | Une ligne par élément de la timeline : `date_debut, date_fin, type, label, sublabel, couleur` |
| **SVG — plage visible** | La timeline dessinée telle qu'à l'écran, sur la période affichée |
| **SVG — toute la période** | Du premier au dernier élément, sur au moins 1 600 px de large |

Le filtre temporel est respecté : seules les lignes visibles sont exportées. Le SVG reprend le mode affiché (dispersion ou couloirs), l'ordre des couloirs et ceux qui sont repliés, toutes les lignes et tous les couloirs (pas seulement ceux à l'écran). C'est un dessin vectoriel, net à l'impression et modifiable dans Inkscape ou Illustrator. Les vignettes y sont dessinées en forme et initiale, sans les images.

En mode anonyme, le SVG n'écrit ni libellé, ni initiale, ni nom de couloir, comme à l'écran.

{{< hint warning >}}
L'export CSV, lui, écrit les libellés en clair même en mode anonyme. Ne vous fiez pas au mode anonyme pour un CSV destiné à circuler.
{{< /hint >}}

---

## Timeline du DataLake

En mode DataLake (bouton **DataLake** de la barre des onglets), la vue Timeline montre la chronologie des données importées : des histogrammes des éléments et des liens datés, puis leur liste quand la période est assez resserrée. Voir [DataLake › Chronologie]({{< relref "datalake#chronologie" >}}).

---

## Cas d'usage

| Scénario | Utilisation |
|----------|-------------|
| **Chronologie du dossier** | Dispersion, ordre Ancien ↑ |
| **Qui était où, quand** | Couloirs par élément, tags des personnes |
| **Durée des relations** | Couloirs avec **Liens**, ou dispersion |
| **Habitudes** | Histogramme d'activité par heure ou par jour |
| **Pistes d'enchaînement** | Causalités, préréglage 30j |
| **Couverture des sources** | Couloirs par source |
| **Relecture de l'enquête** | **Ajouts** |

---

**Voir aussi** : [Mode temporel]({{< relref "temporal-mode" >}}) | [Vue carte]({{< relref "map-view" >}}) | [Dates et fuseaux horaires]({{< relref "dates-timezones" >}})

---
title: "Vue carte"
weight: 5
---

# Vue carte

La carte place les éléments géolocalisés du dossier, leurs liens et leurs zones sur un fond OpenFreeMap, OpenStreetMap ou satellite, en 2D ou en relief.

{{< screenshot "map-view.webp" "Vue carte : éléments regroupés, liens et réglages du panneau Vues" >}}

## Ouvrir la carte

| Méthode | Action |
|---------|--------|
| Touche **2** | Passe en vue carte |
| Bouton **Carte** | En haut, entre Canvas et Timeline |

Le compteur de la barre d'outils donne le nombre d'éléments et de liens affichés : « 12 élément(s) localisé(s) (10 lien(s)) ». Avec un filtre ou une requête, il précise combien sont gardés : « 598 / 1034 élément(s) localisé(s) ». Un dossier sans position affiche « Aucun élément géolocalisé ».

---

## Géolocaliser un élément

### Depuis le panneau de détail

1. Sélectionnez un élément
2. Ouvrez la section **Localisation**
3. Saisissez la latitude et la longitude, ou cliquez **Choisir sur la carte** : cherchez une adresse ou cliquez sur la carte pour placer le marqueur, puis confirmez
4. **Valider** enregistre la position

**Voir sur la carte** passe en vue carte et centre l'élément. **Effacer** (infobulle « Supprimer la localisation ») retire la position.

Un marqueur se déplace aussi directement sur la carte, en le glissant. Ce n'est pas possible pour un élément dont la position est verrouillée (clic droit → **Organiser** → **Verrouiller la position**), ni pour un marqueur qui vient d'un événement.

### Copier / coller les coordonnées GPS

- **Copier** : le bouton à côté de « Coordonnées GPS » copie `latitude, longitude` (6 décimales), à coller dans Google Maps ou un autre outil.
- **Coller** : collez une paire `latitude, longitude` dans l'un des deux champs, les deux se remplissent. Virgule, point-virgule ou espace comme séparateur, et points cardinaux reconnus (`48.8566 N, 2.3522 E`).

Les mêmes actions existent sur les coordonnées de chaque **événement** d'un élément.

---

## Naviguer et sélectionner

### Navigation

| Action | Résultat |
|--------|----------|
| **Glisser** | Déplacer la carte |
| **Molette** | Zoom |
| **Double-clic** | Zoom avant |
| **Clic droit + glisser** | Inclinaison et rotation |
| **Boussole** (en haut à droite) | Remet le nord en haut |

### Sélection et menus

| Action | Résultat |
|--------|----------|
| **Clic sur un marqueur** | Sélectionne l'élément |
| **Maj+clic / Ctrl+clic** | Ajoute l'élément à la sélection ou l'en retire |
| **Clic dans le vide** | Vide la sélection |
| **Clic droit sur un marqueur** | Menu de l'élément : **Ouvrir le détail**, **Mode focus**, **Analyser**, **Organiser**, **Masquer**, **Afficher uniquement**, **Sélectionner les voisins**, **Supprimer** ; avec deux éléments sélectionnés, **Relier** |
| **Clic droit sur un lien** | **Ouvrir le détail**, **Éditer le label**, **Inverser la direction** (lien orienté), **Sélectionner les extrémités**, **Supprimer le lien** |
| **Clic droit sur une zone** | Menu de la zone (dont **Modifier la forme**), avec **Nouvel élément** et **Zone** à cet endroit |
| **Clic droit sur la carte** | **Nouvel élément** géolocalisé à cet endroit, ou **Zone** à dessiner (**Polygone**, **Cercle**, **Carré**) ; sur le canvas, le nouvel élément prend la place libre la plus proche du centre |

{{< screenshot "map-context-menu.webp" "Clic droit sur la carte : nouvel élément ou zone à cet endroit" 540 >}}

Quand des éléments sont sélectionnés, la barre d'outils affiche **Sélection** (cadrer la vue sur eux) et une corbeille (**Supprimer la sélection**).

---

## Rechercher un lieu

Le champ **Rechercher un lieu...** de la barre d'outils centre la carte sur une adresse ou un lieu :

1. Tapez un nom de lieu ou une adresse
2. **Entrée** ou la loupe
3. La carte cadre le résultat et le marque d'un point pendant 8 secondes

{{< hint warning >}}
La recherche passe par Nominatim (OpenStreetMap) : **le texte tapé sort de votre appareil**, comme l'indique l'infobulle du champ. N'y tapez pas une adresse sensible de l'enquête si cette fuite pose problème ; saisissez plutôt les coordonnées dans la section **Localisation**.
{{< /hint >}}

Les résultats suivent la langue de l'interface.

---

## Marqueurs

Les marqueurs reprennent l'apparence des éléments :

| Propriété | Sur la carte |
|-----------|--------------|
| **Couleur** | Couleur du marqueur |
| **Forme** | Rond, carré, rectangle, losange, hexagone, comme sur le canvas |
| **Image** | Miniature de la première pièce jointe (floutée quand les médias sont masqués) |
| **Icône de tag** | Avec le réglage **Icônes de tag**, l'icône dans une forme plus grande, à la place de la miniature |
| **Nom** | Sous le marqueur, coupé à 12 caractères ; masqué en mode anonyme |
| **Sélection** | Bordure accentuée |

### Regroupements

Les marqueurs proches se regroupent en une pastille qui donne leur nombre. Un clic zoome jusqu'à les séparer. Quand ils sont au même endroit (une société et son gérant à la même adresse), le clic les écarte en éventail autour du point.

### Éléments sans position

Un élément localisé, relié directement à des éléments sans position (ni coordonnées, ni événement localisé), porte sous son nom une pastille `+N` à bordure pointillée.

{{< screenshot "map-unlocated.webp" "Pastille +2 dépliée : un mail et un procès-verbal reliés à Marc Delmas, sans position" 450 >}}

- Un clic sur la pastille déploie ces éléments autour du marqueur, reliés par des pointillés ; un second clic les replie
- Un clic sur un élément déployé ouvre son détail
- Au-delà de 12, la dernière étiquette `+N` sélectionne tous les autres
- Les éléments masqués ou hors filtres ne comptent pas ; en mode temporel, seuls comptent les liens actifs

---

## Liens

Les liens entre éléments localisés sont tracés d'un marqueur à l'autre :

- couleur et style du lien (continu, tirets, pointillés) ;
- flèche pour un lien orienté ;
- libellé au milieu, sauf si **Libellés des liens** est coupé ;
- un clic sélectionne le lien, un clic droit ouvre son menu.

---

## Zones géographiques

Une zone est un élément dont la position est une surface : périmètre de surveillance, zone d'intérêt, secteur d'intervention.

### Créer une zone

Le bouton **Zone** de la barre d'outils dessine la forme choisie dans la flèche à côté ; le clic droit sur la carte propose les mêmes formes.

| Forme | Dessin |
|-------|--------|
| **Polygone** | Un clic par sommet ; double-clic, ou clic sur le premier point, pour fermer |
| **Cercle** | 1er clic au centre, la souris règle le rayon (affiché en direct : « r = 17.19 km »), 2e clic pour valider |
| **Carré** | 1er clic au centre, la souris règle la taille, 2e clic pour valider |

{{< screenshot "map-zone-draw.webp" "Dessin d'un cercle : le rayon s'affiche pendant le tracé" 400 >}}

**Échap** annule le dessin en cours. La zone créée s'appelle « Nouvelle zone », avec le tag **Zone** et les propriétés **Surface** et, pour un cercle, **Rayon**.

### Modifier une zone

Double-cliquez sur la zone, ou choisissez **Modifier la forme** dans son menu ou dans la section **Localisation** de son détail (rubrique **Géométrie**, la carte s'ouvre et cadre la zone).

| Forme | Édition |
|-------|---------|
| **Polygone / Carré** | Glissez un sommet pour le déplacer ; cliquez un point intermédiaire pour ajouter un sommet ; clic droit sur un sommet pour le retirer (3 sommets au moins) |
| **Cercle** | Quatre poignées (N, E, S, O) règlent le rayon |

{{< screenshot "map-zone-edit.webp" "Cercle en édition : poignées cardinales, et rubrique Géométrie du détail" >}}

Cliquez en dehors de la zone pour enregistrer, **Échap** pour annuler. Une zone qui vient d'un événement ne se modifie pas sur la carte : passez par l'éditeur de l'événement.

### Déplacer une zone

Glissez le marqueur central de la zone : la forme suit, intacte.

### Coordonnées en texte et relief

- L'icône `<>` à côté de **Modifier la forme** (**Modifier en GeoJSON**) montre les sommets de la zone en texte, sous la forme d'une liste de paires `[longitude, latitude]` (3 au moins), modifiable.
- Sur un **événement**, le bouton **GeoJSON** accepte un `Polygon` collé depuis un outil externe (QGIS, geojson.io…), seul ou dans une `Feature` ou une `FeatureCollection`.
- Le bouton **3D** à côté de l'altitude (**Extrusion 3D**) dresse la zone en volume, à une hauteur tirée de son **Altitude**.

---

## Densité

Le bouton **Densité au lieu des marqueurs** (flamme, groupe **Densité** du panneau **Vues**) remplace marqueurs et regroupements par une carte de chaleur : elle montre où les éléments se concentrent. Les liens restent en traits fins, sans libellés ni flèches. Le compteur devient « 13 point(s) de densité ».

{{< screenshot "map-density.webp" "Densité : les concentrations du dossier, avec la légende et le curseur Intensité" >}}

Deux sources, à côté du bouton :

| Source | Ce qui compte |
|--------|---------------|
| **Éléments** | Un point par élément affiché, à sa position courante |
| **Événements** | Un point par événement localisé des éléments affichés : un élément très actif pèse plus |

La densité suit ce qui est affiché : les éléments hors filtre ou hors requête ne comptent pas. Avec le mode temporel, la source Événements ne garde que les événements de la période choisie, ou ceux qui précèdent l'instant choisi (la densité s'accumule pendant la lecture).

La légende, en bas à gauche, va de **Faible** à **Forte**. Elle propose :

- **Couleurs** : trois palettes, violet → magenta, bleu nuit → jaune, orange → brun ;
- **Intensité** : baissez si tout sature, montez si tout reste pâle ;
- **Pondérer par élément** (source Événements) : un élément qui a des milliers de points GPS ne domine plus la carte ; ses n événements pèsent ensemble √n au lieu de n.

{{< hint info >}}
Les couleurs sont relatives : une même teinte ne correspond pas à un nombre fixe d'éléments, d'un niveau de zoom à l'autre.
{{< /hint >}}

---

## Relief et fonds de carte

### Relief

Le groupe **Relief** du panneau **Vues** a deux boutons, coupés par défaut :

- **Mode 3D** (globe) : la carte devient un globe au dézoom, le terrain prend du relief et la vue s'incline à 45°. Coupé, la carte est plate (projection Mercator).
- **Bâtiments 3D** : à partir du zoom 14, les bâtiments sont dessinés en volume, à leur hauteur.

{{< screenshot "map-3d.webp" "Mode 3D et bâtiments 3D sur le Vieux-Port de Marseille" >}}

### Fonds de carte

La liste **Fond de carte** du panneau **Vues** propose :

| Fond | Rendu |
|------|-------|
| **OpenFreeMap · Automatique** | Suit le thème clair ou sombre de l'application (par défaut) |
| **OpenFreeMap · Clair** | Fond très sobre, qui laisse ressortir les éléments |
| **OpenFreeMap · Détaillé** | Routes, reliefs et limites administratives plus lisibles |
| **OpenFreeMap · Sombre** | Équivalent sombre du fond clair |
| **OpenFreeMap · Contrasté** | Contrastes renforcés, utile en projection ou en plein soleil |
| **OSM** | Carte OpenStreetMap standard (tuiles images) |
| **Satellite** | Imagerie satellite Esri |

{{< screenshot "map-satellite.webp" "Fond Satellite sur le port de Fos, avec la zone tracée plus haut" >}}

Les tuiles viennent des serveurs de ces fournisseurs, et celles du relief (mode 3D) d'Amazon S3 : la zone que vous regardez leur est connue, comme pour tout site de cartographie.

---

## Réglages de la carte

En vue carte, l'onglet **Vues** du panneau latéral ouvre **Affichage sur la carte**. Ces réglages sont propres à l'appareil.

| Réglage | Effet |
|---------|-------|
| **Fond de carte** | Le fond et sa variante |
| **Relief** | **Mode 3D** et **Bâtiments 3D** |
| **Densité** | Carte de chaleur au lieu des marqueurs, avec sa source |
| **Noms des marqueurs** | Masquer les noms sous les marqueurs ; un marqueur sélectionné garde le sien |
| **Icônes de tag** | Montrer les éléments par l'icône de leur tag, à la place de la miniature (voir [Tags et propriétés]({{< relref "tags-properties" >}})) |
| **Liens** | Masquer toutes les lignes de lien |
| **Libellés des liens** | Masquer les libellés des liens (visible quand **Liens** est actif) |
| **Afficher la légende** | La légende du dossier, partagée avec le canvas ; le crayon la modifie |

L'export SVG reprend ces réglages : noms ou liens masqués n'y figurent pas.

---

## Mode temporel

Le bouton **Temporel** de la barre d'outils, présent quand des éléments sont datés, fait défiler le dossier dans le temps, à une date ou sur une période. La barre est la même que sur le canvas : voir [Mode temporel]({{< relref "temporal-mode" >}}).

Les éléments sont datés par leurs événements, leur période et leurs propriétés date retenues dans le panneau **Filtres** (voir [Filtres et vues]({{< relref "filters-views" >}})). Un dossier daté seulement par des propriétés (« Début des faits ») a donc lui aussi un mode temporel.

Deux boutons s'ajoutent à la barre sur la carte :

- **Suivre les événements** (viseur) : pendant la lecture, la carte se déplace jusqu'aux événements de chaque date avant de passer à la suivante.
- **Afficher la trace (événements passés)** : les positions déjà parcourues restent sous forme de points, dans la couleur de l'élément ; le chemin se dessine au fil de la lecture.

Quand plusieurs événements tombent au même endroit, un badge `+N` sur le marqueur en donne la liste (« 3 événements ici »).

---

## DataLake sur la carte

Quand le [DataLake]({{< relref "datalake" >}}) du dossier est ouvert, la carte montre ses lignes localisées avec celles du graphe : « 21 000 dans le DataLake · 12 dans le graphe », le second nombre comptant les éléments localisés du graphe. Le bouton **Zone** devient **Sélection** : il entoure une zone pour sélectionner les lignes du DataLake qui s'y trouvent (« Dans la zone : N »), sans créer d'élément. Le détail est dans [DataLake]({{< relref "datalake#carte" >}}).

---

## Barre d'outils

| Bouton | Action |
|--------|--------|
| **Rechercher un lieu...** | Rechercher un lieu (Nominatim) |
| **Zone** et sa flèche | Dessiner une zone : polygone, cercle ou carré |
| **Temporel** | Activer ou couper le mode temporel (dossier daté) |
| **Sélection** | Cadrer la vue sur les éléments sélectionnés (sélection non vide) |
| Corbeille | **Supprimer la sélection** (sélection non vide) |
| Flèches | **Ajuster à tous les éléments** |
| Export | **Exporter en CSV** ou **Exporter en SVG** |

---

## Exports

### Export CSV

Export de la barre d'outils → **Exporter en CSV** : les éléments localisés, un par ligne, triés par nom, avec les colonnes `label`, `type`, `latitude`, `longitude`, `couleur`, `tags`.

### Export SVG

Export de la barre d'outils → **Exporter en SVG** : la carte telle qu'à l'écran (cadrage, zoom, regroupements, filtres). Quand la légende du dossier est affichée, elle est dessinée sous la carte.

- Le **fond de carte** est intégré comme une image, à la résolution de l'écran.
- Les **zones**, **liens** (couleur, pointillés, flèches), **marqueurs**, **regroupements** et **libellés** sont en vectoriel : nets à l'impression, modifiables dans Inkscape ou Illustrator.
- Les **crédits du fond de carte** (OpenStreetMap, OpenFreeMap, Esri) sont écrits en bas à droite, comme à l'écran : gardez-les si vous diffusez la carte.
- En mode anonyme, aucun nom n'est écrit ; avec les médias masqués, les images des marqueurs sont omises.

Les badges d'événements du mode temporel et les éléments sans position déployés ne sont pas repris.

### Export GeoJSON

Pour un SIG (QGIS, ArcGIS), exportez le dossier : bouton **Exporter** de l'en-tête du dossier, format **GeoJSON** (voir [Exporter]({{< relref "../import-export/export" >}})).

| Contenu | Géométrie |
|---------|-----------|
| Éléments localisés | Point |
| Zones | Polygon |
| Événements localisés | Point ou Polygon |
| Liens dont les deux extrémités sont localisées | LineString |

---

**Voir aussi** : [Mode temporel]({{< relref "temporal-mode" >}}) | [Timeline]({{< relref "timeline" >}}) | [DataLake]({{< relref "datalake" >}})

---
title: "Vue carte"
weight: 5
---

# Vue carte

Visualisez vos éléments géolocalisés sur une carte interactive avec rendu 3D.

{{< screenshot "map-view.webp" "Vue carte : éléments géolocalisés, regroupements et liens" >}}

## Activer la vue carte

| Méthode | Action |
|---------|--------|
| Touche **2** | Mode carte |
| Bouton vue | Clic sur l'icône carte |

---

## Géolocaliser un élément

### Depuis le panneau de détail

1. Sélectionnez un élément
2. Section **Localisation**
3. Cliquez pour ouvrir le sélecteur de position
4. Cherchez une adresse ou cliquez sur la carte pour placer le marqueur
5. Confirmez la position

Le marqueur est déplaçable : glissez-le pour ajuster la position.

### Copier / coller les coordonnées GPS

La section **Localisation** affiche les coordonnées GPS (latitude, longitude) éditables directement.

- **Copier** : le bouton de copie à côté de « Coordonnées GPS » place les coordonnées dans le presse-papier au format `latitude, longitude` (directement collable dans Google Maps, etc.).
- **Coller** : collez une paire `latitude, longitude` dans l'un des deux champs — les deux se remplissent automatiquement. Les séparateurs (virgule, point-virgule, espace) et les points cardinaux sont reconnus (`48.8566 N, 2.3522 E`).

Ces deux actions sont également disponibles sur les coordonnées de chaque **événement** d'un élément.

---

## Interactions sur la carte

### Navigation

| Action | Résultat |
|--------|----------|
| **Glisser** | Déplacer la carte |
| **Molette** | Zoom |
| **Double-clic** | Zoom avant |
| **Clic droit + glisser** | Inclinaison (pitch) et rotation |

### Sélection

| Action | Résultat |
|--------|----------|
| **Clic marqueur** | Sélectionne l'élément |
| **Maj+clic / Ctrl+clic marqueur** | Ajoute l'élément à la sélection ou l'en retire |
| **Clic droit marqueur** | Menu de l'élément ; avec deux éléments sélectionnés, **Relier** crée une relation entre eux |
| **Glisser marqueur** | Déplace la position de l'élément |
| **Clic droit sur un lien** | Menu du lien : détail, inversion du sens, sélection des deux extrémités, suppression |
| **Clic droit dans une zone** | Menu de la zone (modifier la forme, supprimer…), avec aussi **Nouvel élément** et **Zone** à cet endroit |
| **Clic droit sur la carte** | **Nouvel élément** géolocalisé à cet endroit, ou **Zone** à dessiner (polygone, cercle, carré) ; sur le canvas, il prend la place libre la plus proche du centre |

---

## Recherche de lieu

Le champ de recherche dans la barre d'outils permet de localiser un lieu sur la carte :

1. Tapez un nom de lieu ou une adresse
2. Appuyez sur **Entrée** ou cliquez sur la loupe
3. La carte se centre sur le résultat avec un marqueur temporaire (8 secondes)

La recherche utilise Nominatim (OpenStreetMap) et respecte la langue de l'interface.

---

## Mode 3D

La carte utilise MapLibre GL JS avec rendu WebGL. Le mode 3D est activé par défaut.

### Globe

Au dézoom maximal, la carte se transforme en globe terrestre. La transition vers la projection Mercator classique est automatique en zoomant.

### Terrain 3D

Le relief est affiché grâce aux données d'élévation. Les montagnes, vallées et plaines sont visibles en inclinant la carte.

### Bâtiments 3D

À partir du zoom 14, les bâtiments sont affichés en volume avec leur hauteur réelle. Activez/désactivez cette option avec le bouton **Bâtiments** du panneau **Vues** (voir [Affichage de la carte](#affichage-de-la-carte)).

### Toggle 3D

Le bouton **3D** du panneau **Vues** permet de basculer entre :
- **Mode 3D** : globe, terrain en relief, inclinaison à 45°
- **Mode 2D** : carte plate classique (projection Mercator)

---

## Apparence des marqueurs

Les marqueurs reprennent l'apparence des éléments :

| Propriété | Affichage carte |
|-----------|-----------------|
| **Couleur** | Couleur du marqueur |
| **Forme** | Forme du marqueur (rond, carré, rectangle, losange, hexagone) |
| **Image** | Miniature si l'élément a une pièce jointe |
| **Sélection** | Bordure accentuée |

### Clusters

Les marqueurs proches sont automatiquement regroupés. Cliquez sur un cluster pour zoomer et voir les marqueurs individuels.

Le compteur de la barre d'outils indique le nombre d'éléments localisés ; quand un filtre ou une requête est actif, il précise combien sont gardés (« 598 / 1034 élément(s) localisé(s) »).

---

## Densité

Le bouton **Densité** du panneau **Vues** remplace les marqueurs et les clusters par une carte de chaleur : elle montre où les éléments se concentrent. Les liens restent affichés en traits fins, sans libellés ni flèches.

Deux sources au choix :

| Source | Ce qui compte |
|--------|---------------|
| **Éléments** | Un point par élément affiché, à sa position courante |
| **Événements** | Un point par événement géolocalisé des éléments affichés |

La densité suit ce qui est affiché : les éléments hors filtre ou hors requête ne comptent pas. Avec le mode temporel, la source Événements ne garde que les événements de la période choisie, ou ceux qui précèdent l'instant choisi (la densité se cumule pendant la lecture).

La légende, en bas à gauche, donne l'échelle de couleurs et un curseur **Intensité** : baissez-le si tout sature, montez-le si tout reste pâle. En mode Événements, **Pondérer par élément** évite qu'un élément très actif (des milliers de points GPS) domine la carte : ses n événements pèsent ensemble √n au lieu de n.

{{< hint info >}}
Les couleurs sont relatives : une même couleur ne correspond pas à un nombre fixe d'éléments, d'un zoom à l'autre ou d'un dossier à l'autre.
{{< /hint >}}

---

## Liens sur la carte

Les liens entre éléments géolocalisés sont affichés comme des lignes sur la carte.

- Les liens reprennent leur couleur et style (continu, pointillé)
- Les liens dirigés affichent une flèche
- Cliquez sur un lien pour le sélectionner

## Éléments sans position

Un élément géolocalisé lié directement à des éléments sans position (ni
coordonnées, ni événement localisé) affiche sous son étiquette une pastille
`+N` à bordure pointillée.

- Cliquez sur la pastille pour déployer ces éléments autour du marqueur, reliés
  par des traits pointillés ; un second clic les replie
- Cliquez sur un élément déployé pour ouvrir son détail
- Au-delà de 12 éléments, la dernière étiquette `+N` sélectionne tous les autres
- Les éléments masqués ou hors filtres ne sont pas comptés ; en mode temporel,
  seuls comptent les liens actifs

---

## Zones géographiques

Les zones permettent de définir des surfaces sur la carte (périmètres de surveillance, zones d'intérêt, secteurs d'intervention…).

### Créer une zone

Le bouton **Zone** dans la barre d'outils propose trois formes via un menu déroulant :

| Forme | Dessin |
|-------|--------|
| **Polygone** | Cliquez pour placer chaque sommet, double-clic ou clic sur le premier point pour fermer |
| **Cercle** | 1er clic = centre, déplacez la souris pour ajuster le rayon (affiché en temps réel), 2e clic = valider |
| **Carré** | 1er clic = centre, déplacez la souris pour ajuster la taille, 2e clic = valider |

Appuyez sur **Échap** pour annuler le dessin en cours.

Un élément de type Zone est créé avec les propriétés **Surface** et **Rayon** (pour les cercles).

### Modifier une zone

Double-cliquez sur une zone pour entrer en mode édition, ou choisissez **Modifier la forme** dans son menu (clic droit) ou dans la section **Localisation** de son détail (la carte s'ouvre et cadre la zone) :

| Type | Mode d'édition |
|------|---------------|
| **Polygone / Carré** | Glissez les sommets pour les déplacer. Cliquez sur les points intermédiaires pour ajouter un sommet. |
| **Cercle** | Quatre poignées cardinales (N, E, S, O) permettent de redimensionner le rayon par glisser-déposer. |

Cliquez en dehors de la zone pour sauvegarder. Appuyez sur **Échap** pour annuler.

### Déplacer une zone

Glissez le marqueur central de la zone pour la déplacer. La forme (polygone, cercle, carré) est conservée.

### Éditer le GeoJSON

L'icône de code à côté de **Modifier la forme**, dans la section **Localisation**, ouvre le GeoJSON de la zone en texte.

Pour les événements avec zone, un éditeur texte permet de copier/coller du GeoJSON depuis un outil externe (QGIS, geojson.io…). Les formats acceptés : `Polygon` (Geometry, Feature ou FeatureCollection).

---

## Fonds de carte

Trois fonds de carte sont disponibles via la liste **Fond de carte** du panneau **Vues** :

| Fond | Description |
|------|-------------|
| **OpenFreeMap** | Carte vectorielle épurée, par défaut, avec plusieurs variantes de rendu |
| **OpenStreetMap** | Carte matricielle standard |
| **Satellite** | Imagerie satellite (Esri) |

La même liste propose les variantes d'OpenFreeMap :

| Variante | Rendu |
|----------|-------|
| **Automatique** | Suit le thème clair ou sombre de l'application (par défaut) |
| **Clair** | Fond très sobre, pensé pour laisser ressortir vos éléments |
| **Détaillé** | Routes, reliefs et limites administratives plus lisibles |
| **Sombre** | Équivalent sombre du fond clair |
| **Contrasté** | Contrastes renforcés, utile en projection ou en plein soleil |

---

## Affichage de la carte

En vue carte, l'onglet **Vues** du panneau latéral montre les réglages de la carte, propres à cet appareil :

| Réglage | Effet |
|---------|-------|
| **Fond de carte** | Le fond, et la variante pour OpenFreeMap |
| **Relief** | Mode 3D et bâtiments 3D |
| **Densité** | Carte de chaleur au lieu des marqueurs, nourrie par les éléments ou les événements |
| **Noms des marqueurs** | Masquer les noms sous les marqueurs ; un marqueur sélectionné garde le sien |
| **Icônes de tag** | Afficher les éléments qui ont une icône par cette icône, dans une forme plus grande, à la place de leur miniature (voir [Tags et propriétés]({{< relref "tags-properties" >}})) |
| **Liens** | Masquer toutes les lignes de lien |
| **Libellés des liens** | Masquer les libellés des liens |
| **Afficher la légende** | La légende du dossier, partagée avec le canvas |

L'export SVG reprend ces réglages : noms ou liens masqués n'y figurent pas.

---

## Mode temporel

Cliquez sur **Temporel** pour naviguer dans le temps, à une date ou sur une période. La barre est la même que sur le canvas : voir [Mode temporel]({{< relref "temporal-mode" >}}).

Les éléments sont datés par leurs événements, leur période et leurs propriétés date retenues dans le panneau **Filtres** (voir [Filtres et vues]({{< relref "filters-views" >}})). Un dossier daté uniquement par des propriétés (« Début des faits ») a donc lui aussi un mode temporel.

---

## Barre d'outils

| Bouton | Action |
|--------|--------|
| **Recherche** | Rechercher un lieu (Nominatim) |
| **Temporel** | Activer/désactiver le mode temporel |
| **Sélection** | Zoomer sur les éléments sélectionnés |
| **Zone** | Dessiner une zone (polygone, cercle ou carré) |
| **Ajuster** | Ajuster la vue pour voir tous les marqueurs |
| **Export** | Exporter la carte en CSV ou en SVG |

---

## Exports

### Export CSV

Icône d'export de la barre d'outils → **Exporter en CSV** : les éléments géolocalisés, un par ligne.

### Export SVG

Icône d'export de la barre d'outils → **Exporter en SVG** : la carte telle qu'à l'écran (cadrage, zoom, clusters, filtres). Quand la légende du dossier est affichée, elle est dessinée sous la carte.

- Le **fond de carte** est intégré comme une image, à la résolution de l'écran.
- Les **zones**, **liens** (couleur, pointillés, flèches), **marqueurs**, **clusters** et **libellés** sont dessinés en vectoriel : nets à l'impression et modifiables dans Inkscape ou Illustrator.
- Les **crédits du fond de carte** (OpenStreetMap, OpenFreeMap, Esri) sont écrits en bas à droite, comme à l'écran : gardez-les si vous diffusez la carte.
- En mode anonyme, aucun libellé n'est écrit ; avec les médias masqués, les images des marqueurs sont omises.

Les badges d'événements du mode temporel et les éléments sans position ne sont pas repris.

### Export GeoJSON

Menu **...** → **Exporter** → **GeoJSON**

Exporte les éléments géolocalisés dans un format compatible SIG (QGIS, ArcGIS).

### Contenu de l'export

| Élément | Format GeoJSON |
|---------|----------------|
| Éléments géolocalisés | Point |
| Zones géographiques | Polygon |
| Liens (si deux extrémités géolocalisées) | LineString |

---

**Voir aussi** : [Timeline]({{< relref "timeline" >}})

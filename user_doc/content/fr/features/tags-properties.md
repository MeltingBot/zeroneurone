---
title: "Tags et propriétés"
weight: 2
---

# Tags et propriétés

Enrichissez vos éléments et liens avec des **tags** pour la catégorisation et des **propriétés** pour les données structurées.

{{< screenshot "tags-manager.webp" "Gestionnaire de tags" >}}

{{< screenshot "properties-section.webp" "Section Propriétés d'un élément" >}}

## Tags

Les tags sont des étiquettes libres pour catégoriser vos éléments et liens.

### Ajouter des tags

1. Sélectionnez un élément ou lien
2. Dans le panneau de détail, section **Tags**
3. Tapez un nouveau tag ou sélectionnez un existant


### Tags suggérés

ZeroNeurone suggère les tags déjà utilisés dans le dossier pour maintenir la cohérence.

### Renommer un tag

Renommez un tag partout dans le dossier courant :

1. Dans le panneau de détail, survolez le tag et cliquez sur l'icône **crayon** (ou double-cliquez sur le nom)
2. Saisissez le nouveau nom, validez avec **Entrée** (Échap pour annuler)

Le renommage s'applique à **tous les éléments et liens du dossier courant** qui portent ce tag, ainsi qu'à la liste de suggestions. Si le tag correspond à un jeu de tags, son apparence (icône, couleur, forme) est reprise sous le nouveau nom. Les autres dossiers ne sont pas affectés.

### Ordre des tags et tag principal

L'ordre des tags compte : le **premier tag** est le tag principal. C'est lui qu'affiche l'option **Premier** de l'affichage sur le canvas, et c'est lui que retiennent certains exports.

Quand un élément ou un lien porte plusieurs tags, le tag principal est entouré d'un cadre. Pour changer l'ordre, faites glisser un tag sur un autre dans le panneau de détail : il prend sa place.

### Filtrer par tags

Utilisez le panneau **Filtres** pour afficher uniquement les éléments avec certains tags.


### Jeux de tags

Les jeux de tags sont des modèles prédéfinis qui associent à chaque tag une apparence et des propriétés suggérées.

**Accéder au gestionnaire** : icône **Tags** (Gérer les tags) dans l'en-tête de la page d'accueil ou dans la barre du haut d'un dossier ouvert

Chaque jeu de tags définit :

| Attribut | Description |
|----------|-------------|
| **Nom** | Nom unique du tag |
| **Description** | Description du concept |
| **Couleur** | Couleur par défaut appliquée à l'élément : une couleur de la palette, ou n'importe quelle teinte avec la case **+** |
| **Forme** | Forme par défaut (cercle, carré, losange, rectangle, hexagone) |
| **Icône** | Icône associée |
| **Couleur icône** | Couleur de l'icône quand l'élément est affiché par son icône ; **Automatique** : sombre ou claire selon la couleur de l'élément |
| **Propriétés suggérées** | Liste de propriétés pré-typées proposées à l'ajout du tag |

Lorsque vous appliquez un tag issu d'un jeu à un élément, son apparence (couleur, forme, icône et couleur de l'icône) est automatiquement définie et les propriétés suggérées sont proposées. Les propriétés suggérées sont aussi proposées quand le tag est ajouté à un lien ou au dossier lui-même (onglet **Détail**, sans sélection).

**Appliquer aux éléments existants** : modifier un jeu de tags ne change pas les éléments qui le portent déjà. Quand un dossier est ouvert, la fenêtre d'édition propose **Appliquer au dossier ouvert**, avec deux cases et le nombre d'éléments concernés :

- **Apparence** : couleur, forme, icône et couleur de l'icône du jeu, pour les éléments dont c'est le tag principal (le premier). Seuls les réglages définis par le jeu sont appliqués.
- **Propriétés manquantes** : ajoute, vides, les propriétés suggérées qui manquent aux éléments portant le tag ; les valeurs déjà saisies ne changent pas.

Un **Ctrl+Z** annule l'application en une fois.

**Import/Export** : Les jeux de tags peuvent être exportés et importés au format JSON ou CSV pour les partager entre dossiers. Les icônes personnalisées référencées sont embarquées dans le JSON. Les jeux de tags utilisés dans un dossier sont également inclus dans l'export du dossier (ZIP/JSON) et recréés à l'import s'ils n'existent pas déjà.

### Icônes personnalisées (SVG)

En plus des icônes intégrées (Lucide), vous pouvez importer vos propres icônes SVG — par exemple des logos de services (GitHub, Discord…) téléchargés depuis [Simple Icons](https://simpleicons.org) :

1. Ouvrez le sélecteur d'icône (jeu de tags, ou icône d'un tag dans le panneau de détail)
2. Dans la section **Mes icônes**, cliquez sur le bouton d'import et choisissez un fichier `.svg` (64 Ko max)
3. L'icône est nettoyée (scripts et références externes supprimés), passée en monochrome et suit automatiquement la couleur du thème

Les icônes importées sont globales (disponibles dans tous les dossiers) et voyagent dans les exports de dossiers et de jeux de tags. Pour en supprimer une, survolez-la dans le sélecteur et cliquez sur la corbeille.

> **Licences** : ZeroNeurone n'embarque aucun logo de marque. Si vous importez le logo d'un service, son usage relève de votre responsabilité (droit des marques).

**Jeux intégrés** : ZeroNeurone fournit des jeux de tags par défaut (Personne, Entreprise, Compte bancaire, Lieu…). Ils ne peuvent pas être supprimés mais peuvent être modifiés. Le bouton **Réinitialiser** restaure les jeux par défaut.

### Affichage des tags sur le canvas

Dans le panneau **Vues**, configurez l'affichage des tags :

| Option | Description |
|--------|-------------|
| **Aucun** | Tags masqués |
| **Premier** | Affiche seulement le premier tag |
| **Tous** | Affiche tous les tags |

### Éléments affichés par leur icône

Dans le panneau **Vues**, l'option **Icônes de tag** affiche chaque élément qui a une icône par cette icône, à la place de son libellé ou de son média. L'élément garde sa couleur et sa forme, et son nom passe dessous. La carte a la même option, dans ses réglages d'affichage.

{{< screenshot "canvas-tag-icons.webp" "Éléments affichés par l'icône de leur tag, avec la légende du dossier" >}}

- L'icône et sa couleur sont celles du **tag principal** (le premier), recopiées sur l'élément quand le tag est posé, comme la couleur et la forme. Elles voyagent donc avec le dossier et sont partagées en collaboration.
- Un élément sans icône à lui (tagué avant que son tag en ait une) affiche celle de son premier tag qui en a une, et suit ses changements. **Apparence** la montre.
- Changer l'icône d'un jeu de tags ne change pas les éléments qui ont déjà la leur : utilisez **Appliquer au dossier ouvert**, ou la section **Apparence** de l'élément (aussi en sélection multiple), qui permet de choisir une autre icône, sa couleur, ou de la retirer.
- Une icône retirée dans **Apparence** le reste : l'élément ne prend plus celle de son tag.
- Une **icône personnalisée** n'est visible que sur les appareils où elle a été importée. Ailleurs, l'élément s'affiche normalement.
- L'option est propre à cet appareil. Elle est reprise dans les exports PNG et SVG du canvas et dans l'export SVG de la carte.

---

## Propriétés personnalisées

Les propriétés permettent d'ajouter des données structurées à vos éléments et liens.

### Types de propriétés

| Type | Utilisation |
|------|-------------|
| **Texte** | Chaîne libre |
| **Nombre** | Valeur numérique |
| **Date** | Date avec sélecteur |
| **Booléen** | Oui/Non |
| **URL** | Lien cliquable ; plusieurs URL possibles, une par ligne : au survol d'une ligne, **+** en ajoute une, **×** la retire |
| **Email** | Adresse email |
| **Téléphone** | Numéro de téléphone |
| **Date & heure** | Date et heure avec sélecteur |
| **Choix** | Liste déroulante avec options prédéfinies |
| **Géo** | Coordonnées géographiques (point ou polygone) |
| **Pays** | Sélecteur de pays (avec drapeau) |
| **Lien** | Référence vers un autre élément du dossier |

### Ajouter une propriété

1. Sélectionnez un élément
2. Section **Propriétés** dans le panneau de détail
3. Cliquez **+ Ajouter une propriété**
4. Choisissez le type et entrez la valeur

### Enregistrer les propriétés dans un tag

Pour réutiliser les propriétés d'un élément sur d'autres éléments du même tag, cliquez **Enregistrer dans le tag** sous ses propriétés (affiché quand l'élément a au moins un tag et une propriété).

1. Choisissez le tag : un tag absent des jeux de tags est marqué « nouveau » et sera créé
2. Cochez les propriétés à enregistrer ; celles que le tag propose déjà sont grisées (« déjà dans le tag »)
3. **Enregistrer**

Seuls le **nom** et le **type** de chaque propriété sont enregistrés, jamais sa valeur (pour une liste de choix, les choix connus sont repris). Les propriétés deviennent des propriétés suggérées du tag dans les [jeux de tags](#jeux-de-tags) : elles seront proposées à chaque ajout de ce tag.


### Propriétés prédéfinies

Créez des modèles de propriétés pour accélérer la saisie :

1. Menu **⋯** → **Paramètres** → **Propriétés**
2. Définissez vos propriétés avec nom, type et valeurs par défaut


### Afficher les propriétés sur le canvas

1. Panneau **Vues** → **Affichage des propriétés**
2. Cochez les propriétés à afficher comme badges


### Extraire une propriété en élément

Transformez une propriété en un élément autonome sur le canvas :

1. Survolez la propriété dans le panneau de détail
2. Cliquez sur l'icône **↗** (Extraire en élément)
3. Un nouvel élément est créé avec la **valeur** de la propriété, relié à l'élément source
4. Le **nom** de la propriété devient le libellé du lien et un tag du nouvel élément (`Email` : `Alice —Email→ alice@exemple.fr`, tag `Email`)

Une propriété géographique donne sa position au nouvel élément, une propriété date sa date ; il reprend la source de l'élément d'origine. La propriété est retirée de l'élément source. L'opération est réversible avec **Ctrl+Z**.

---

## Confiance et source

### Niveau de confiance

Chaque élément et lien peut avoir un niveau de confiance (0-100%).


| Niveau | Signification suggérée |
|--------|------------------------|
| 0-25% | Rumeur, non vérifié |
| 25-50% | Source unique, à confirmer |
| 50-75% | Sources multiples |
| 75-100% | Vérifié, documenté |

### Indicateur visuel

Activez l'indicateur de confiance dans **Vues** pour voir le niveau directement sur le canvas (bordure colorée).


### Source

Documentez l'origine de chaque information :

- Document de référence
- Témoignage
- Base de données
- Observation directe

---

## Dates et périodes

### Date simple

Pour les éléments : une date unique (événement ponctuel).

### Période (liens)

Pour les liens : date de début et date de fin optionnelle.


Ces dates sont utilisées par la **Timeline** pour la visualisation chronologique.

---

**Voir aussi** : [Filtres et vues]({{< relref "filters-views" >}})

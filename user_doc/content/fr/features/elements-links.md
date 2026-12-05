---
title: "Éléments et liens"
weight: 1
---

# Éléments et liens

Les **éléments** et **liens** sont les briques fondamentales de votre analyse dans ZeroNeurone.

{{< screenshot "element-detail.webp" "Détail d'un élément : identité, notes, tags" >}}

{{< screenshot "link-detail.webp" "Détail d'un lien : éléments liés, libellé, direction" >}}

## Éléments

Un élément représente n'importe quel concept : personne, lieu, organisation, objet, événement, document...

### Créer un élément

**Double-clic** sur le canvas pour créer un nouvel élément à cet emplacement.


### Propriétés d'un élément

| Propriété | Description |
|-----------|-------------|
| **Label** | Nom affiché sur le canvas. Si un autre élément porte déjà ce nom, un avertissement s'affiche ; **Voir** centre la vue sur lui (clics successifs : doublon suivant). Le bouton cible, à droite du libellé, centre la vue sur l'élément lui-même (canvas, carte ou timeline) |
| **Notes** | Description libre, texte long |
| **Tags** | Étiquettes pour catégoriser |
| **Confiance / cotation** | Niveau de certitude (0-100%) ou cotation Europol / Amirauté, selon le [modèle d'évaluation]({{< relref "evaluation" >}}) du dossier |
| **Source** | Origine de l'information, avec liens cliquables ([voir ci-dessous](#liens-dans-la-source)) |
| **Date** | Date associée (pour la timeline) |
| **Géolocalisation** | Coordonnées (pour la carte) |
| **Propriétés** | Champs personnalisés (clé/valeur) |

### Liens dans la source

Le champ **Source** tient sur une ligne : plusieurs sources sont séparées par « ; » (un point-virgule suivi d'un espace). **Entrée** n'ajoute pas de ligne, et un texte collé sur plusieurs lignes est mis bout à bout avec « ; ». Le champ s'agrandit avec son contenu. Il accepte des liens au format Markdown `[libellé](cible)` :

```text
[Pièce 12](asset:3fa1c2d9) ; [Article](https://exemple.fr/a)
```

Les sources saisies sur plusieurs lignes avant ce changement, ou apportées par un import, sont converties à l'ouverture du dossier (sauf dossier clos ou en lecture seule). i2 Analyst's Notebook, entre autres, refuse une source contenant un saut de ligne.

| Cible | Au clic |
|-------|---------|
| `https://…` | Ouvre la page dans un nouvel onglet ; une adresse écrite seule (sans `[libellé]`) est aussi un lien |
| `asset:` + début de l'empreinte SHA-256 du fichier (8 caractères minimum) | Ouvre l'aperçu du fichier joint du dossier |

Hors édition, seuls les libellés s'affichent, une source par ligne ; au-delà de trois, **+N autres** déplie la liste. Cliquez à côté d'un lien pour modifier le texte brut. Un fichier absent du dossier s'affiche grisé. Les autres cibles restent du texte. Certaines extensions ajoutent leurs propres liens.

Dans la matrice, la timeline, les rapports et les exports ANX et Obsidian, les liens sont remplacés par leur libellé (les liens web restent des liens dans les rapports et Obsidian), et les sources tiennent sur une ligne. Les exports CSV et JSON gardent le texte tel quel.

### Apparence visuelle

Personnalisez l'apparence de chaque élément :

| Option | Valeurs |
|--------|---------|
| **Couleur** | Palette de 12 couleurs |
| **Forme** | Cercle, carré, losange, hexagone |
| **Taille** | Petit, moyen, grand |
| **Taille du texte** | XS (8px), S (12px), M (14px), L (18px), XL (22px) |
| **Bordure** | Couleur, style, épaisseur 1, 2, 3, 4 ou 8 px |

Sélectionnez un élément pour afficher ses poignées de redimensionnement. Maintenez **Alt (⌥)** pendant le glissement d'une poignée pour **conserver les proportions**.

### Verrouillage de position

Empêchez les déplacements accidentels en verrouillant la position d'un élément.

**Verrouiller/Déverrouiller :**
- **Menu contextuel** (clic-droit) → Verrouiller/Déverrouiller la position
- **Panneau Détail** → Section Apparence → Bouton cadenas

**Comportement :**
- Un élément verrouillé ne peut pas être déplacé
- En multi-sélection, verrouiller s'applique à tous les éléments sélectionnés
- Lors d'un déplacement groupé, les éléments verrouillés restent en place

### Événements

Les éléments peuvent avoir des **événements** associés, chacun avec une date, une description et éventuellement une géolocalisation (point ou zone polygonale).

La ville à droite de l'heure indique son fuseau : cliquez dessus pour saisir une heure dans le fuseau de la source. Voir [Dates et fuseaux horaires]({{< relref "dates-timezones" >}}).

### Extraire un événement en élément

Transformez un événement en un élément autonome sur le canvas :

1. Survolez l'événement dans le panneau de détail
2. Cliquez sur l'icône **↗** (Extraire en élément)
3. Un nouvel élément est créé avec le nom de l'événement, relié à l'élément source
4. Les dates de l'événement sont portées par le **lien** (la relation temporelle)

Cette opération est réversible avec **Ctrl+Z**.

---

## Liens

Un lien représente une relation entre deux éléments. Les liens sont des **citoyens de première classe** : ils ont leurs propres métadonnées, pas seulement un trait entre deux points.

### Créer un lien

1. **Glisser** depuis un élément vers un autre élément
2. Le lien est créé avec un label par défaut

Pour deux éléments éloignés : sélectionnez-les, puis clic droit → **Relier**. Le lien part de l'élément sous le menu (depuis le fond ou le cadre du lasso : du premier sélectionné) vers l'autre.


### Créer un élément lié

**Glisser** depuis un élément vers le vide pour créer simultanément un nouvel élément et le lien qui les relie.

### Relier toute une sélection

Avec plusieurs éléments sélectionnés, **glissez un lien depuis l'un d'eux** vers un autre élément : chaque élément sélectionné est relié à la cible. Un seul **Ctrl+Z** annule tous les liens créés.

Pour repérer les liens qui manquent, voir aussi les [suggestions de liens]({{< relref "link-suggestions" >}}).


### Propriétés d'un lien

| Propriété | Description |
|-----------|-------------|
| **Label** | Type de relation (ex: "connaît", "travaille pour") |
| **Notes** | Description détaillée |
| **Confiance / cotation** | Selon le [modèle d'évaluation]({{< relref "evaluation" >}}) du dossier |
| **Source** | Origine de l'information |
| **Période** | Date de début et fin, avec fuseau de la source si besoin ([Dates et fuseaux horaires]({{< relref "dates-timezones" >}})) |
| **Dirigé** | Flèche indiquant le sens |
| **Propriétés** | Champs personnalisés |

Clic droit sur un lien :

- **Inverser la direction** : la flèche change de sens, comme avec le réglage Direction du panneau Détail. La source et la cible du lien restent les mêmes. L'entrée n'apparaît que sur un lien à une seule flèche
- **Sélectionner les extrémités** : sélectionne les deux éléments reliés

Pour qu'un lien tracé à la main (glisser d'un élément à un autre, élément lié) porte d'office une flèche vers la cible, activez la flèche du groupe **Flèche et libellés** (Liaisons) dans le panneau **Vues** (section [Affichage du canvas]({{< relref "filters-views" >}})). Les suggestions acceptées, les imports et les plugins n'en tiennent pas compte.

Pour que les libellés longs passent à la ligne, activez le retour à la ligne au même endroit, puis réglez le nombre de caractères par ligne (20 par défaut, de 5 à 200). La coupure se fait aux espaces : un mot plus long que la largeur reste entier. Elle s'applique à tous les liens du dossier, sur le canvas comme dans les exports SVG, PNG et le rapport interactif.

### Apparence des liens

| Option | Valeurs |
|--------|---------|
| **Couleur** | Palette de couleurs |
| **Style** | Continu, pointillé, tirets |
| **Épaisseur** | 1, 2, 3, 4 ou 8 px |
| **Taille du texte** | XS (8px), S (12px), M (14px), L (18px), XL (22px) |

### Tracé à angles droits

Avec la courbure **orthogonal** (panneau Vue, Style des liens), un lien sélectionné porte une poignée sur chacun de ses segments.

| Geste | Effet |
|-------|-------|
| Glisser une poignée | Déplace le segment, les angles restent droits |
| Glisser la poignée d'un segment collé à un élément | Crée un décrochement : le bout contre l'élément reste en place |
| Double-cliquer une poignée | Coupe le segment en deux, chaque moitié se déplace seule |
| Réaligner deux segments | Ils se rejoignent (aimantation près de l'alignement) |

Les coudes restent à leur place sur le canevas quand un élément bouge : seuls les segments qui le touchent suivent. Quand les deux éléments du lien bougent ensemble du même déplacement (sélection glissée, flèches du clavier, groupe déplacé), le tracé suit en entier ; pendant un glisser, il rejoint le lien au relâchement. Le premier tracé à la main fixe les côtés de départ et d'arrivée du lien, que l'ancrage automatique ne change plus. **Réinitialiser le tracé** (clic droit sur le lien) revient au tracé automatique. Chaque modification s'annule par Ctrl+Z.

Une réorganisation automatique (**Arrange**) éloigne les deux bouts d'un lien différemment : elle efface les tracés dessinés qu'elle casse, et Ctrl+Z les rend avec les positions. Pour effacer d'un coup les tracés de plusieurs liens, sélectionnez-les (ou leurs éléments), clic droit, **Réinitialiser les tracés**.

Le tracé dessiné apparaît dans les exports SVG, PDF et rapport interactif. Sur un grand graphe dessiné en vue simplifiée, les liens restent droits.

### Points de cassure (angles libres)

Avec la courbure **droit**, un lien sélectionné peut être cassé à n'importe quel angle, comme dans i2 Analyst's Notebook. Une petite poignée ronde marque le milieu de chaque segment, une poignée carrée chaque point de cassure.

| Geste | Effet |
|-------|-------|
| Glisser la poignée ronde | Ajoute un point de cassure à cet endroit |
| Glisser un point de cassure | Le déplace ; il s'aimante à l'horizontale ou à la verticale d'un point voisin |
| Double-cliquer un point de cassure | Le supprime |

Comme pour les angles droits : les points restent en place quand un seul élément bouge et suivent quand les deux bougent ensemble, le premier point fixe les côtés de départ et d'arrivée du lien, **Réinitialiser le tracé** revient à la ligne droite, Ctrl+Z annule. Les points apparaissent dans les exports SVG, PDF et rapport interactif. Ils sont gardés à part du tracé à angles droits : changer de courbure ne les perd pas.


---

## Sélection multiple

### Rectangle de sélection

Cliquez-glissez sur le fond du canvas pour dessiner un rectangle de sélection.

### Ajouter à la sélection

**Ctrl+clic** pour ajouter ou retirer un élément de la sélection.

Clic droit → **Sélectionner les voisins** : ajoute à la sélection les éléments reliés par un lien affiché (filtres, éléments masqués et onglet actif pris en compte).

### Menu de la sélection

Le clic droit sur un élément de la sélection, sur le cadre du lasso ou sur le fond ouvre le même menu, qui agit sur toute la sélection : **Mode focus**, **Analyser**, **Organiser** (grouper, ajouter au groupe, fusionner, verrouiller), **Onglets**, **Masquer**, **Afficher uniquement**. Sur un élément hors de la sélection, le menu ne porte que sur lui.

### Sélectionner des liens

| Action | Résultat |
|--------|----------|
| **Maj+clic** ou **Ctrl+clic** sur un lien | Ajoute le lien à la sélection, ou l'en retire |
| **Ctrl+Shift+A** | Sélectionne tous les liens affichés |
| Clic droit sur la sélection → **Sélectionner leurs liens** | Remplace la sélection d'éléments par les liens qui les touchent |
| Clic droit sur le fond, sans sélection → **Sélectionner tous les liens** | Comme Ctrl+Shift+A |

Les liens affichés tiennent compte des filtres, des éléments masqués et de l'onglet actif.

### Sélection et changement de vue

Si la sélection a changé dans une autre vue (carte, timeline, matrice), le canvas se centre dessus à votre retour : zoom 1 au plus, plusieurs éléments cadrés ensemble. Une sélection inchangée conserve votre position. La carte, elle, zoome déjà sur la sélection à son ouverture.

### Opérations groupées

Avec plusieurs éléments sélectionnés :

- Appliquer des tags à tous
- Modifier la couleur/forme de tous
- Modifier la taille du texte de tous
- Supprimer tous
- Déplacer en groupe
- Aligner les éléments
- Distribuer les éléments

Avec plusieurs liens sélectionnés, le panneau **Modification en masse** modifie en une fois le **libellé**, la direction, le style, l'épaisseur, la couleur, les tags, les propriétés et la confiance. Si les liens n'ont pas tous le même libellé, le champ affiche « Valeurs multiples » ; le laisser vide ne change rien.

Chaque modification en masse s'annule en un seul **Ctrl+Z**.

### Copier / coller

**Ctrl+C** copie les éléments sélectionnés (et les liens qui les relient), **Ctrl+V** les colle (nouveaux identifiants, position sous le curseur). Le copier/couper/coller est aussi disponible dans le menu contextuel.

Le collage fonctionne **d'une enquête à l'autre** : copiez dans un dossier, ouvrez un autre dossier, collez. Le presse-papiers est conservé en mémoire uniquement (rien n'est écrit sur disque, effacé au rechargement). En collage inter-enquêtes, les **pièces jointes** ne sont pas recopiées (elles restent propres à leur dossier d'origine).

### Alignement et distribution

Quand 2 éléments ou plus sont sélectionnés, un bouton **Aligner** apparaît dans la barre d'outils du canvas.

| Action | Description |
|--------|-------------|
| **Gauche** | Aligne tous les éléments sur la position X la plus à gauche |
| **Centre H** | Aligne sur la moyenne des positions X |
| **Droite** | Aligne sur la position X la plus à droite |
| **Haut** | Aligne sur la position Y la plus haute |
| **Centre V** | Aligne sur la moyenne des positions Y |
| **Bas** | Aligne sur la position Y la plus basse |
| **Distribuer H** | Espace régulièrement sur l'axe horizontal (3+ éléments) |
| **Distribuer V** | Espace régulièrement sur l'axe vertical (3+ éléments) |

#### Objet de référence

Par défaut, l'alignement utilise les positions extrêmes ou moyennes du groupe. Vous pouvez choisir un **objet de référence** dans le menu déroulant : tous les autres éléments s'aligneront sur sa position.

Le dernier élément cliqué individuellement (avant ou pendant la sélection) est proposé comme référence. Vous pouvez aussi changer la référence directement dans le menu.

L'opération est réversible avec **Ctrl+Z**.


---

## Groupes

Organisez vos éléments en **groupes** visuels.

### Créer un groupe

1. Sélectionnez plusieurs éléments
2. Clic-droit → **Organiser** → **Grouper**

Après une sélection au lasso (Maj + glisser), le clic-droit se fait sur le cadre de sélection.

Le groupe apparaît comme un cadre englobant ses membres, là où ils se trouvent. Les groupes et les éléments déjà dans un groupe ne sont pas repris. Sa couleur (panneau Détail, **Apparence**) teinte légèrement son fond, sur le canvas comme dans les exports.

Pour des éléments dispersés, **Grouper et rapprocher** (même menu) les range d'abord en grille autour du centre de leur ensemble, dans leur ordre de lecture : le groupe reste compact. **Grouper** ne déplace rien. Un groupe déjà créé se resserre avec **Rapprocher les membres** (ci-dessous).


### Manipuler un groupe

- **Clic sur le groupe** : sélectionne le groupe entier
- **Double-clic** : entre dans le groupe pour éditer les membres
- **Ajouter au groupe** : sélectionnez le groupe et les éléments à y mettre, puis clic-droit → **Ajouter au groupe** (sous **Organiser**). Les éléments se rangent dans le cadre, sous les membres actuels, et le cadre s'agrandit pour les contenir. Les éléments déjà dans un autre groupe ne sont pas repris
- **Clic-droit sur un membre → Retirer du groupe** : l'élément sort du groupe et reste à sa place
- **Clic-droit → Rapprocher les membres** : range les membres en grille dans le coin haut gauche du groupe, dans leur ordre de lecture (de haut en bas, puis de gauche à droite), et ajuste le cadre. Utile quand les membres étaient dispersés sur le canvas. Leur place d'avant n'est rendue que par **Ctrl+Z**, tant que l'historique de la session existe (il disparaît au rechargement de la page ou à la fermeture du dossier)

---

## Fusionner des éléments

Combinez plusieurs éléments en un seul lorsqu'ils représentent le même concept.

### Procédure

1. Sélectionnez **2 éléments ou plus** (Ctrl+clic, sélection au lasso, ou **Chercher les similaires**)
2. Clic-droit → **Fusionner**
3. Choisissez quel élément conserver (son label et son apparence seront gardés). Au-delà de 2, la liste indique le nombre de liens de chacun ; le plus relié est proposé par défaut
4. Dans **À garder**, décochez les tags et les valeurs de propriétés à écarter
5. Confirmez la fusion

**À garder** présente les éléments côte à côte, l'élément conservé en premier : une ligne pour les tags, puis une par propriété, avec une case par valeur. Tout est coché au départ. Un tag ou une valeur que plusieurs éléments partagent se coche ou se décoche partout à la fois. Les propriétés dont les valeurs diffèrent d'un élément à l'autre sont signalées par une icône. La case en tête d'une colonne garde ou écarte tout ce qu'apporte cet élément.

Avant de confirmer, la fenêtre signale les notes qui seront mises bout à bout et, si des clés gardent plusieurs valeurs, le nombre de propriétés après fusion. Un seul **Ctrl+Z** annule toute la fusion ; **Ctrl+Maj+Z** la refait avec les mêmes choix.

### Ce qui est fusionné

| Donnée | Comportement |
|--------|-------------|
| **Tags** | Ceux restés cochés dans **À garder** (tous par défaut) |
| **Propriétés** | Les valeurs restées cochées dans **À garder** (toutes par défaut, doublons évités) |
| **Événements** | Union (dédupliqués par identifiant) |
| **Notes** | Concaténées (séparées par ---) |
| **Fichiers joints** | Union |
| **Confiance** | Valeur la plus haute |
| **Cotation** | Celle de l'élément conservé, sinon celle de l'autre élément |
| **Source** | Combinées si différentes, une par ligne |
| **Liens** | Tous transférés vers l'élément conservé |

### Gestion des liens en doublon

Les liens vers un même tiers sont tous gardés : plusieurs liens en parallèle peuvent être autant de faits distincts (un virement, un appel chacun). Seul un lien apporté par l'élément fusionné qui dit exactement la même chose qu'un lien de l'élément conservé (même sens, même libellé, mêmes dates, mêmes propriétés) est fusionné avec lui : leurs tags sont unis, leurs notes mises bout à bout si elles diffèrent.

Les liens directs entre éléments fusionnés sont supprimés.

---

**Voir aussi** : [Tags et propriétés]({{< relref "tags-properties" >}})

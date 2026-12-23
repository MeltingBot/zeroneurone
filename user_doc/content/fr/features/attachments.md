---
title: "Fichiers joints"
weight: 7
---

# Fichiers joints

Attachez des documents, images et fichiers à vos éléments, et à vos liens, pour enrichir votre documentation.


{{< screenshot "files-section.webp" "Section Fichiers d'un élément" >}}

## Formats supportés

| Catégorie | Formats |
|-----------|---------|
| **Images** | PNG, JPG, GIF, WebP, SVG, TIFF |
| **Documents** | PDF, DOCX, XLSX, PPTX |
| **Emails** | EML (RFC 822) |
| **Autres** | Tout fichier (stocké, prévisualisation limitée) |

---

## Ajouter des fichiers

### Glisser-déposer

1. Sélectionnez un élément
2. Glissez un fichier depuis votre explorateur
3. Déposez sur le panneau de détail ou sur l'élément


### Bouton d'ajout

1. Sélectionnez un élément
2. Panneau de détail → Section **Fichiers**
3. Cliquez **+ Ajouter un fichier**
4. Sélectionnez le fichier


### Coller une image

1. Copiez une image (capture d'écran, image web…)
2. Sélectionnez un élément
3. **Ctrl+V** : l'image est attachée à l'élément

> Tout ajout de fichier (collage, glisser-déposer, bouton) est annulable avec **Ctrl+Z** ; **Ctrl+Y** le rétablit.


### Télécharger les médias des liens

Clic droit sur un élément → **Télécharger les médias** : ZeroNeurone télécharge chaque URL de ses propriétés de type **lien** et joint à l'élément ce qui revient comme image, vidéo, son ou PDF. Une page web n'est pas jointe ; elle est pourtant demandée comme les autres URL, car seule la réponse dit ce qu'est l'adresse. La plupart des sites refusent cette demande venue d'une autre page (CORS) : l'adresse d'un post ou d'un profil compte alors parmi les échecs. Avec plusieurs éléments sélectionnés, le menu de la sélection (clic droit sur l'un d'eux, sur le cadre du lasso ou sur le fond) propose l'action pour tous. Le nombre d'URL figure dans le menu ; à la fin, un message compte les médias joints, les URL qui ne sont pas des médias et les échecs.

Un échec vient le plus souvent d'un lien expiré (les adresses des médias des réseaux sociaux sont signées et ne durent que quelques jours) ou d'un serveur qui refuse les téléchargements depuis une autre page web (CORS). Dans ce cas, ouvrez le lien et enregistrez le fichier à la main. Au-delà de 50 Mo, un fichier n'est pas téléchargé.

{{< hint warning >}}
**Discrétion.** Chaque URL des propriétés lien est demandée, directement depuis votre navigateur, y compris l'adresse du post ou du profil sur le site de la plateforme : celle-ci (Meta pour Instagram et Facebook, par exemple) voit l'adresse IP publique de votre connexion (celle du VPN ou du proxy s'il y en a un) et l'URL de l'instance ZeroNeurone ouverte dans votre navigateur (en-tête `Origin`, que le navigateur envoie toujours), et peut rapprocher ces requêtes du post. ZeroNeurone n'envoie ni la page d'origine (`Referer`) ni cookie. Si l'enquête ne doit pas laisser cette trace, téléchargez depuis un poste ou une connexion prévus pour cela.
{{< /hint >}}


### Fichiers sur un lien

Une pièce peut prouver la relation elle-même plutôt que l'une des deux parties : l'acte de vente d'une transaction, un ordre de virement, un relevé d'appels. Sélectionnez le lien : son panneau de détail a lui aussi une section **Fichiers**, avec le même glisser-déposer, le même bouton et le même collage (**Ctrl+V** avec le lien sélectionné).

- Sur le canvas, un trombone suivi du nombre de fichiers s'affiche sous le libellé du lien (à masquer dans le panneau **Vues**, section **Liaisons**, groupe **Afficher**).
- Le texte extrait des fichiers d'un lien est indexé : la recherche (Ctrl+K) retrouve le lien.
- Ils figurent dans la synthèse (tableau des liens et liste des fichiers joints), dans le rapport interactif (un clic sur le trombone d'un lien affiche ses fichiers), dans l'export Obsidian (la ligne de relation pointe vers leur copie dans `attachments/`) et sur le compagnon mobile (sous le lien, dans la fiche de chacun de ses deux éléments).
- Les fichiers d'un lien n'ont ni miniature sur le canvas ni import de métadonnées (ces métadonnées alimentent les propriétés et la position d'un élément).
- Quand deux éléments sont fusionnés et que deux de leurs liens identiques n'en font plus qu'un, le lien conservé garde les fichiers des deux.

{{< hint info >}}
**Lien ou élément ?** Une relation entre deux parties, prouvée par une pièce : un fichier sur le lien suffit. Une transaction à plusieurs parties (vendeur, acheteur, notaire, bien) ou portant plusieurs pièces se représente mieux par un élément « Vente du … » relié à chacune.
{{< /hint >}}


---

## Prévisualisation

### Images

Les images s'affichent en miniature sur le canvas. Lorsque vous zoomez ou redimensionnez un noeud au-dela de 250px a l'ecran, l'image en pleine resolution se charge automatiquement depuis le stockage local. Un retour au dezoom revient a la miniature legere. Jusqu'a 30 images HD sont mises en cache simultanement.

**Masquer le média sur un élément** — dans le panneau **Fichiers**, le lien « Masquer le média sur le nœud » affiche le **label** de l'élément à la place de son image sur le canvas. Le fichier reste attaché ; seul l'affichage change. Ce réglage est propre à l'élément (distinct du bouton global « flouter les médias » de la barre d'outils).

**Médias floutés à l'ouverture** — pour un dossier sensible, activez **Médias floutés à l'ouverture** dans le panneau **Vues** (section Affichage du canvas) : les médias sont floutés à chaque ouverture du dossier, et dès que l'option est activée (y compris par un collaborateur en session partagée). Le bouton « flouter les médias » de la barre d'outils les rend visibles le temps de la session.

**Aperçu plein écran** — l'icône œil de la ligne du fichier ouvre l'image avec des contrôles de zoom, de 40 % à 300 %. L'image s'ouvre ajustée à la largeur et la fenêtre défile autour d'elle une fois agrandie : utile pour lire un document scanné ou examiner un détail sur une photo de scène. Les mêmes contrôles s'appliquent à l'aperçu PDF.

**Plusieurs fichiers** — quand l'élément en a plusieurs, l'aperçu passe de l'un à l'autre : flèches de l'en-tête (le compteur indique la position) ou touches ← →. Depuis le canvas, clic droit sur l'élément → **Aperçu** parcourt ses images, PDF, vidéos et sons ; depuis le panneau **Fichiers**, tous ses fichiers. Les vidéos et les sons se lisent dans l'aperçu.

**Métadonnées** — le bouton **i** de l'en-tête ouvre, à droite de l'image, tout ce que le fichier dit de lui-même : EXIF, GPS, IPTC, XMP, profil couleur, en-tête PNG. En tête figurent l'appareil, la date de prise de vue et la position ; l'icône de copie copie l'ensemble en texte. Le volet suit le passage d'une image à l'autre. Rien n'est écrit dans l'élément : pour en faire des propriétés, utilisez **Extraire les métadonnées** dans le panneau **Fichiers**. Une date EXIF n'a pas de fuseau : elle s'affiche telle qu'écrite par l'appareil. Les photos publiées sur les réseaux sociaux (Instagram, Facebook…) sont en général dépouillées de leurs métadonnées par la plateforme.

Le bouton **i** existe dans l'aperçu de tout fichier : une rubrique **Fichier** (nom, taille, type, SHA-256), puis pour un PDF, un document Office ou un mail ce que l'import des métadonnées en lit (auteur, dates, expéditeur, IP d'origine…). Une vidéo ou un son n'a que la rubrique Fichier.


### PDF

Les PDF s'ouvrent dans une visionneuse intégrée. Les pages défilent en continu ; le compteur suit la page en cours et les flèches sautent d'une page à l'autre.

- **Ajuster** — « Largeur de la page » ou « Page entière ». Le mode choisi est conservé si le panneau change de taille ; zoomer à la main le quitte.
- **Rechercher** — la loupe à côté de la pagination, ou Ctrl+F dans l'aperçu. La recherche ignore la casse et les accents ; les résultats sont surlignés, Entrée passe au suivant, Maj+Entrée au précédent, Échap ferme la recherche.
- **Sélectionner** — le texte se sélectionne et se copie comme dans un document ; relâcher la souris dans une zone vide arrête la sélection à cet endroit.


### Emails

L'aperçu d'un mail (.eml) montre ses en-têtes et son texte ; ses pièces jointes sont listées au-dessus. L'œil ouvre l'aperçu d'une pièce jointe (image, PDF, texte, mail…) par-dessus le mail. **Ajouter à l'élément** (icône fichier +) joint une pièce jointe à l'élément ou au lien qui porte le mail, comme un fichier déposé ; une coche marque celles qu'il a déjà.

### Autres fichiers

Les autres formats affichent une icône et permettent le téléchargement.

---

## Gestion des fichiers

### Actions disponibles

| Action | Description |
|--------|-------------|
| **Prévisualiser** | Ouvrir dans la visionneuse |
| **Télécharger** | Sauvegarder sur votre machine |
| **Extraire en élément** | Créer un élément à côté, relié à celui-ci, qui prend le fichier et reprend sa source (Ctrl+Z annule) |
| **Extraire le texte** | Lancer ou relancer l'extraction du contenu textuel |
| **Effacer le texte** | Supprimer le texte extrait de l'index |
| **Supprimer** | Retirer le fichier de l'élément ou du lien |


### Fichiers partagés

Un même fichier peut être attaché à plusieurs éléments et liens :

- Le fichier n'est stocké qu'une fois (déduplication)
- Le retirer d'un élément ou d'un lien le laisse sur les autres
- Quand plus rien ne l'utilise (ni élément, ni lien, ni image d'élément, ni source qui le cite), le retirer l'**efface** du navigateur : il ne revient pas au rechargement et ne part plus dans les exports
- Exceptions : si un élément ou un lien supprimé qui le portait peut encore revenir par **Ctrl+Z**, ou si le dossier est partagé (l'annulation d'un collaborateur peut en avoir besoin), le fichier reste stocké, sans partir dans les exports ; voir **Fichiers inutilisés** ci-dessous

### Fichiers inutilisés

Les fichiers des éléments et liens supprimés restent stockés dans le navigateur pour qu'une annulation (**Ctrl+Z**) les ramène. Ils ne partent dans aucun export, mais ils ne sont pas effacés d'eux-mêmes, même après un rechargement.

Pour les restaurer ou les effacer : panneau du dossier, section **Rétention**, liste **Fichiers inutilisés** (nom, taille, aperçu au survol, total en tête). Cochez des fichiers, ou **Tout sélectionner**, puis utilisez les icônes en tête de liste :

- **Restaurer** : crée un élément par fichier au centre de la vue, le fichier joint et le nom du fichier en libellé ; **Ctrl+Z** les retire et remet les fichiers dans la liste
- **Effacer** (corbeille), puis confirmer. Une annulation ne les ramènera plus, ni la vôtre ni celle d'un collaborateur dans un dossier partagé. La liste n'apparaît que s'il y en a.

---

## Stockage

### Stockage local

Les fichiers sont stockés **localement** dans votre navigateur via OPFS (Origin Private File System).

{{< hint info >}}
**100% local** : Vos fichiers ne quittent jamais votre machine sans action explicite.
{{< /hint >}}

### Déduplication

ZeroNeurone utilise le hash SHA-256 pour éviter les doublons :

- Même fichier attaché 10 fois = stocké 1 seule fois
- Économise l'espace de stockage

### Limites

| Limite | Valeur |
|--------|--------|
| **Taille max par fichier** | Dépend du navigateur (~2 Go) |
| **Espace total** | Quota navigateur |

En navigation privée, Safari et Firefox refusent le stockage de fichiers (OPFS) : aucun fichier ne peut être joint (voir [Stockage des données]({{< relref "../reference/data-storage" >}})).

---

## Extraction de métadonnées

ZeroNeurone extrait automatiquement les métadonnées des fichiers joints et propose de les importer comme propriétés de l'élément.

### Formats supportés

| Format | Métadonnées extraites |
|--------|----------------------|
| **JPEG, TIFF, WebP** | Date de prise de vue, appareil (fabricant/modèle), dimensions, exposition, ouverture, ISO, focale, **coordonnées GPS** |
| **PDF** | Créateur, producteur, dates création/modification, nombre de pages |
| **DOCX, XLSX, PPTX** | Auteur, modifié par, dates création/modification, titre, sujet, nombre de pages/mots |
| **EML** | Expéditeur, destinataires, sujet, date d'envoi, Message-ID, client de messagerie, IP d'origine (dernier relais public), chemin de retour et Répondre-à s'ils diffèrent de l'expéditeur, pièces jointes, liens du corps et images distantes (pixels de tracking) |

### Processus d'import

Lorsque vous ajoutez un fichier contenant des métadonnées :

1. Une fenêtre affiche les métadonnées détectées
2. Sélectionnez celles à importer (toutes cochées par défaut)
3. Cliquez **Importer** ou **Ignorer**

Les métadonnées importées deviennent des propriétés de l'élément.

Pour plusieurs fichiers ajoutés en une fois, cochez **Appliquer aux fichiers suivants** : le même choix (importer ces métadonnées, ou ignorer) vaut pour les autres fichiers de l'ajout, y compris ceux encore en chargement.

### Relancer l'extraction

Si vous avez cliqué **Ignorer**, ou si vous souhaitez simplement y revenir plus tard, le bouton **Extraire les métadonnées** (icône information) de la ligne du fichier relance l'analyse. Il est disponible sur tous les types de fichiers, y compris les images, où il permet de récupérer les coordonnées GPS d'une photo après coup. Si le fichier n'en contient aucune, un message vous le signale.

### Géolocalisation automatique

Si une image contient des **coordonnées GPS** (EXIF) :

- Une option "Coordonnées GPS" apparaît dans la liste
- Si importées, l'élément est automatiquement géolocalisé
- L'élément devient visible sur la vue carte

{{< hint info >}}
**Astuce** : Les photos de smartphones contiennent souvent des coordonnées GPS. Importez-les pour placer automatiquement vos éléments sur la carte.
{{< /hint >}}

---

## Extraction de texte

ZeroNeurone extrait automatiquement le contenu textuel des fichiers PDF, DOCX, ODT et texte (TXT, Markdown, CSV...) lors de l'ajout a un element. Ce texte est indexe pour la recherche globale (Ctrl+K).

### Formats supportes

| Format | Extraction |
|--------|-----------|
| **PDF** | Texte selectionnable (jusqu'a 100 pages) |
| **DOCX** | Contenu textuel extrait du XML Word |
| **ODT** | Contenu textuel extrait du format OpenDocument |
| **TXT, MD, CSV** | Contenu integral |

### Visualisation

Le texte extrait est indique sous le nom de fichier par un compteur de caracteres. Cliquez dessus pour deplier un apercu du contenu.

### Actions

| Action | Icone | Description |
|--------|-------|-------------|
| **Extraire / Re-extraire** | ScanText | Lancer l'extraction a la demande (ou la relancer) |
| **Effacer** | FileX2 | Supprimer le texte extrait de l'index |

### Recherche

Le texte extrait est automatiquement indexe dans le moteur de recherche. Un Ctrl+K avec un mot present dans un PDF retrouvera l'element auquel le fichier est attache.

{{< hint info >}}
**Astuce** : Si l'extraction automatique echoue (PDF scanne sans texte selectionnable), le bouton ScanText permet de relancer l'extraction a tout moment.
{{< /hint >}}

---

## Export avec fichiers

### Export ZIP

L'export **ZIP** inclut les fichiers joints aux éléments et aux liens. Les fichiers que plus rien n'utilise (ceux d'un élément ou d'un lien supprimé, gardés pour pouvoir annuler la suppression) n'y figurent pas :

```
enquete.zip
├── dossier.json          # Métadonnées
└── assets/              # Fichiers joints
    ├── abc123.pdf
    ├── def456.png
    └── ...
```


### Autres formats

Les exports JSON, CSV, GraphML n'incluent **pas** les fichiers (métadonnées uniquement).

---

## Import avec fichiers

### Import ZIP

L'import ZIP restaure automatiquement les fichiers joints.


### Correspondance

Les fichiers sont réassociés aux éléments et aux liens via leur identifiant dans le JSON.

---

**Voir aussi** : [Recherche]({{< relref "search" >}})

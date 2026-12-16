---
title: "Exporter"
weight: 1
---

# Exporter un dossier

Sauvegardez et partagez vos dossiers dans différents formats.


{{< screenshot "export-dialog.webp" "Fenêtre d'export" >}}

## Ouvrir l'export

Menu **⋯** → **Exporter**

Les formats sont rangés par usage : **Sauvegarde** (ZIP, JSON), **Graphe** (GraphML, GEXF, GML, DOT, ANX), **Données** (CSV, GeoJSON), **Notes** (Obsidian) et **Image** (PNG, SVG, PDF). Choisissez un format, réglez ses options s'il en a, puis **Exporter**. La fenêtre se rouvre sur le dernier format utilisé.

## Export caviardé

La case **Caviarder** produit un export sans information identifiante, dans tous les formats. Elle est cochée d'office quand le mode anonyme est actif. Une confirmation est demandée avant l'export. Le dossier lui-même n'est pas modifié.

| Retiré | Gardé |
|--------|-------|
| Libellés (remplacés par `███ 1`, `███ 2`… pour les éléments, `███` pour les liens) | Structure du graphe : éléments, liens, groupes, sens des liens |
| Notes, sources, propriétés, libellés et descriptions des événements | Positions sur le canevas, apparence, tags |
| Géolocalisation des éléments et des événements | Dates et événements (sans leur texte) |
| Fichiers joints, commentaires, rapport, requêtes et historique des requêtes | Confiance et cotation |
| Nom, description, auteur, tags et propriétés du dossier ; noms des onglets et des vues (numérotés) | Onglets et vues (sans leur recherche ni leur requête) |
| Données ajoutées par les extensions (ZIP) | |

Les éléments sont numérotés plutôt que tous nommés `███` : le graphe reste lisible, et les formats qui identifient un élément par son libellé (ANX, Obsidian) ne les fusionnent pas.

En PNG, le canevas est capturé en mode anonyme, sans les images des éléments. Le fichier est nommé `redacted_{date}_{heure}.{extension}` (`redacted_canvas_…` pour les images), sans le nom du dossier.

Les tags restent : un tag nominatif (« Famille Dupont ») apparaît donc dans l'export.

---

## Empreinte SHA-256

Après un export ZIP, ZIP chiffré ou JSON, la fenêtre d'export reste ouverte et affiche l'**empreinte SHA-256** du fichier téléchargé, avec un bouton pour la copier. Depuis la liste des dossiers, l'empreinte s'affiche dans une petite fenêtre.

- Notez-la à part (procès-verbal, rapport, courriel). À l'import, ZeroNeurone affiche celle du fichier reçu (voir [Importer]({{< relref "import#controle-integrite" >}})). N'importe qui peut aussi la recalculer sans ZeroNeurone et vérifier que le fichier n'a pas changé : `sha256sum fichier.zip` sous Linux, `shasum -a 256 fichier.zip` sous macOS, `Get-FileHash fichier.zip` sous Windows.
- L'empreinte vaut pour **ce fichier-là**. Deux exports du même dossier, même sans aucune modification entre les deux, donnent deux empreintes différentes (date d'export, noms des fichiers joints dans l'archive) : conservez et transmettez le fichier dont vous avez noté l'empreinte.
- L'archive ZIP contient aussi `SHA256SUMS`, l'empreinte de chacun de ses fichiers (option **Inclure l'empreinte SHA** du ZIP, cochée par défaut). Une fois l'archive décompressée, `sha256sum -c SHA256SUMS` les vérifie ; l'import les vérifie aussi (voir [Importer]({{< relref "import" >}})).

{{< hint warning >}}
`SHA256SUMS` repère un fichier abîmé ou modifié après l'export, pas une modification volontaire : qui modifie un fichier peut aussi réécrire la liste. Seule l'empreinte notée à part permet de le démontrer.
{{< /hint >}}

## Formats disponibles

### ZIP (Recommandé)

**Format complet** incluant métadonnées et fichiers joints.

| Propriété | Valeur |
|-----------|--------|
| Extension | `.zip` |
| Contenu | JSON + fichiers |
| Fichiers joints | ✅ Inclus |
| Usage | Sauvegarde, transfert complet |

Structure de l'archive :

```
enquete_2024-01-15.zip
├── dossier.json          # Métadonnées complètes
├── SHA256SUMS            # Empreinte de chaque fichier
└── assets/               # Fichiers joints
    ├── a1b2c3.pdf
    ├── d4e5f6.png
    └── ...
```

Si le dossier a un DataLake, l'archive le contient aussi, dans un dossier `imported/`. Un export caviardé le laisse de côté.

{{< hint info >}}
**Recommandé** pour la sauvegarde et le transfert entre machines.
{{< /hint >}}

Pendant la construction de l'archive (ZIP, ZIP chiffré, coffre Obsidian), depuis le dossier ou depuis la liste des dossiers, une fenêtre suit l'avancement : fichiers joints, données du dossier, compression, chiffrement.

---

### DataLake

**Le DataLake seul**, sans le graphe, en `.zip` (`.znzip` si chiffré). Proposé dans **Sauvegarde** quand le dossier a un DataLake. L'archive se réimporte dans un dossier qui n'a pas encore de DataLake ; sinon, l'import est refusé (« Ce dossier a déjà un DataLake »).

---

### JSON

**Métadonnées uniquement** sans les fichiers.

| Propriété | Valeur |
|-----------|--------|
| Extension | `.json` |
| Contenu | Métadonnées structurées |
| Fichiers joints | ❌ Non inclus |
| Usage | Intégration, backup léger |

Contenu :

```json
{
  "version": "1.5",
  "exportedAt": "2024-01-15T10:30:00Z",
  "investigation": { ... },
  "elements": [ ... ],
  "links": [ ... ]
}
```

Le fichier est indenté pour rester lisible. Cochez **Compact (sans mise en forme)** pour l'écrire sur une ligne : il est plus petit, et se réimporte de la même façon.

---

### CSV

**Tableur** avec éléments, liens et événements dans un format tabulaire.

| Propriété | Valeur |
|-----------|--------|
| Extension | `.csv` |
| Contenu | Tableau unifié |
| Fichiers joints | ❌ Non inclus |
| Usage | Excel, LibreOffice, analyse externe |

Colonnes :

| Colonne | Description |
|---------|-------------|
| type | "element", "lien" ou "event" |
| label | Nom (libellé de l'événement pour "event") |
| de / vers | Source/cible (liens) ; pour "event", `de` = élément parent |
| notes | Notes / description |
| tags | Tags séparés par ; |
| confiance | 0-100 |
| cotation_echelle / cotation_source / cotation_info | Cotation Europol ou Amirauté (voir [évaluation]({{< relref "features/evaluation" >}})) |
| date / date_fin | Date de l'événement et fin éventuelle (événements) |
| date_debut / date_fin | Période (liens) |
| fuseau | Fuseau de la source ; les heures de la ligne sont écrites dans ce fuseau |
| ... | Propriétés personnalisées |

Formats de date : voir [Dates et fuseaux horaires]({{< relref "features/dates-timezones" >}}).

Les **événements** rattachés aux éléments sont exportés en lignes `type=event` : un aller-retour export → import reconstruit la chronologie à l'identique.

Options :

| Option | Effet |
|--------|-------|
| Contenu | **Tout** (réimportable comme graphe), **Éléments** (avec leurs événements) ou **Liens** seuls. Les liens gardent les noms de leurs éléments dans `de` / `vers` |
| Séparateur | Virgule, point-virgule ou tabulation. Excel en français attend le point-virgule |
| Compatible Excel | Prépare le fichier pour un double-clic dans Excel : marque UTF-8 (BOM) pour les accents, et séparateur attendu par Excel dans la langue de l'interface (point-virgule, virgule en anglais). Le séparateur reste modifiable |

L'import de ZeroNeurone reconnaît ces trois séparateurs (et le `|`) ainsi que la marque UTF-8.


---

### GraphML

**Format graphe** pour outils d'analyse de réseaux.

| Propriété | Valeur |
|-----------|--------|
| Extension | `.graphml` |
| Contenu | XML graphe |
| Fichiers joints | ❌ Non inclus |
| Usage | Gephi, yEd, Cytoscape |


---

### GEXF

**Format natif Gephi** avec attributs visuels (positions, couleurs, tailles).

| Propriété | Valeur |
|-----------|--------|
| Extension | `.gexf` |
| Contenu | XML graphe (GEXF 1.3, namespace `viz`) |
| Fichiers joints | ❌ Non inclus |
| Usage | Gephi |

Le graphe s'ouvre dans Gephi avec la même disposition et les mêmes couleurs que sur le canvas. Positions préservées (axe Y adapté pour un rendu à l'endroit), couleurs converties en RGB, notes et tags en attributs de nœud, confiance en attribut d'arête. La direction des liens est conservée (`forward`/`backward`/bidirectionnel).

---

### GML

**Format texte** lisible par Gephi, yEd, Cytoscape, NetworkX et igraph.

| Propriété | Valeur |
|-----------|--------|
| Extension | `.gml` |
| Contenu | Texte GML (nœuds, arêtes, `graphics`) |
| Fichiers joints | ❌ Non inclus |
| Usage | NetworkX, igraph, yEd, Cytoscape |

Positions (centre du nœud), tailles, formes, couleurs, notes, tags, confiance et propriétés sont exportés. Chaque arête indique ses flèches (`targetArrow`, `sourceArrow`) : les liens sans flèche restent non orientés. Les nœuds reçoivent des identifiants numériques ; les noms de propriétés sont réduits aux lettres, chiffres et `_`.

Le GML n'accepte que l'ASCII : les accents et autres caractères spéciaux sont écrits sous forme de codes (`é` → `&#233;`), ce que NetworkX exige. Un logiciel qui ne décode pas ces codes les affichera tels quels ; pour Gephi, préférez le GEXF.

Avec NetworkX, si plusieurs éléments ont le même libellé, lisez le fichier avec `nx.read_gml(chemin, label='id')`.

---

### DOT (Graphviz)

**Format texte** de Graphviz, lisible par Graphviz, NetworkX et Gephi.

| Propriété | Valeur |
|-----------|--------|
| Extension | `.dot` |
| Contenu | Graphe DOT (`digraph` dès qu'un lien a une flèche, sinon `graph`) |
| Fichiers joints | ❌ Non inclus |
| Usage | Graphviz, NetworkX, outils d'analyse |

Libellés, formes, couleurs, bordures en tirets, notes (`tooltip`), tags, confiance, source et propriétés sont exportés. Chaque lien indique son sens (`dir`) : les liens sans flèche restent non orientés. Les positions sont écrites en points et épinglées (`pos="x,y!"`) : `neato -n -Tsvg fichier.dot` redessine le graphe tel qu'il est sur le canvas, alors que `dot` refait sa propre mise en page.

Les nœuds gardent leur identifiant DOT d'origine s'ils viennent d'un import DOT, sinon `n0`, `n1`… Un export puis un réimport redonnent les mêmes éléments, liens et positions.

Pour copier seulement une partie du graphe : sélectionnez au moins deux éléments, puis **clic droit → Copier en → DOT (Graphviz)**.

---

### ANX (i2 Analyst's Notebook)

*Ce projet n'est affilié ni à IBM, ni à i2 Group, ni à N. Harris Computer Corporation, ni à aucun autre éditeur. « i2 », « i2 Analyst's Notebook » et « ANB » sont des marques de leurs propriétaires respectifs (usage nominatif).*

**Format d'échange i2** pour transmettre un graphe à un analyste travaillant sous Analyst's Notebook.

| Propriété | Valeur |
|-----------|--------|
| Extension | `.anx` |
| Contenu | XML i2 (entités, liens, types, attributs) |
| Fichiers joints | ❌ Non inclus |
| Usage | i2 Analyst's Notebook |

Le fichier s'ouvre directement dans Analyst's Notebook, sans spécification d'import. Les positions du canvas, les couleurs, la direction et l'épaisseur des liens sont conservées. Le tracé des liens dessiné à la main aussi : en courbure **droit**, les points de cassure ; en courbure **orthogonal**, les angles retouchés. Ils deviennent les coins du lien dans i2, qui les garde en place quand les entités bougent. Un tracé automatique et les liens courbes arrivent droits : i2 les dispose librement. Avec **Liens multiples** sur « Un seul » ou « Un par sens » (panneau Vues), les liens d'une même paire sont transmis avec cette multiplicité : Analyst's Notebook les affiche réunis de la même façon. Le premier tag de chaque élément devient son type d'entité i2, les tags suivants deviennent des attributs, et les propriétés sont transmises avec leur type lorsque i2 possède un équivalent : les nombres, les dates et les booléens sont préservés, les autres types sont transmis en texte.

Les propriétés affichées sur le canvas (panneau **Vues**) arrivent dans i2 avec **Afficher sur graphe**, **Valeur** et **Nom de classe** cochés : elles s'affichent sous l'entité ou le lien (« Marque Audi A6 break ») sans réglage dans Analyst's Notebook. Les autres propriétés sont transmises sans être affichées. Les nombres gardent leurs décimales. Quand deux entités sont fusionnées dans i2, les textes sont combinés avec un espace, les nombres additionnés (réglage par défaut d'i2, coordonnées comprises), la date la plus récente est gardée et les booléens combinés par un OU.

**Images** : la première image jointe à un élément s'affiche dans Analyst's Notebook à la place de l'icône de son type. Elle est réduite à 128 pixels au plus et rendue carrée (bords transparents), puis intégrée au fichier sous la forme d'une icône personnalisée : rien à installer. Analyst's Notebook copie ces icônes dans sa bibliothèque d'icônes, **sur le poste qui ouvre le fichier**, où elles restent après la suppression du graphe : pensez-y pour des photos de personnes. Chaque image porte un nom tiré de son contenu, de sorte qu'un autre graphe n'affiche jamais l'image d'un autre. Un export caviardé ne contient aucune image.

**Options** : **Images des éléments**, **Propriétés affichées** et **Tracé des liens**, cochées par défaut, décident si les images, l'affichage des propriétés sur le graphe et les coins des liens font partie de l'export. Décochées, les images ne sont pas transmises, toutes les propriétés arrivent dans i2 sans être affichées, et tous les liens arrivent droits.

Certaines notions de ZeroNeurone n'ont pas d'équivalent dans i2 et ne sont pas transmises. Les groupes et les annotations ne sont pas exportés ; les éléments contenus dans un groupe sont placés à leur position réelle et conservent le nom du groupe dans un attribut. Une zone géographique est réduite à son point central, une plage de dates à deux attributs, et les formes, les tailles personnalisées et les médias joints autres que la première image sont perdus. Un lien dont une extrémité n'est pas exportée est omis, pour ne pas produire de référence sans cible.

i2 fusionne les entités de même identité. Deux éléments au même libellé (homonymes) reçoivent donc des identités distinctes, `Jean Martin` et `Jean Martin (2)`, tout en gardant le même libellé affiché dans Analyst's Notebook.

Le niveau de confiance est transmis dans le grade 1 d'i2 (1 à 5). Dans un dossier en [modèle Europol ou Amirauté]({{< relref "features/evaluation" >}}), la fiabilité de la source est transmise dans le grade 1 et l'exactitude de l'information dans le grade 2, par position dans la grille (A = 1).

Un [événement coté]({{< relref "features/evaluation" >}}) transmet ses grades de la même façon sur sa fiche (Card). Une propriété cotée est suivie d'un attribut « Téléphone (cotation) » qui contient le code (`B2`, `70%`).

Le format binaire natif `.anb` n'est pas proposé à l'export : sa structure n'est pas documentée publiquement. ZeroNeurone sait le lire, mais en écrire un fichier qu'i2 accepte demanderait de reproduire toute la palette et les styles internes.

---

### Obsidian (coffre)

**Coffre Obsidian** : une fiche Markdown par élément, pour prolonger l'analyse dans Obsidian.

| Propriété | Valeur |
|-----------|--------|
| Extension | `.zip` |
| Contenu | Fiches `.md`, fichiers `.canvas`, rapport |
| Fichiers joints | ✅ Inclus |
| Usage | Obsidian (graphe, rétroliens, Dataview, Bases) |

Structure de l'archive :

```
enquete_2024-01-15_obsidian.zip
└── Enquête/                  # Le coffre
    ├── Enquête.md            # Index : description, canvas, rapport, fiches
    ├── Éléments/             # Une fiche par élément (et par groupe)
    │   ├── Personne/         # Option « Un dossier par tag principal »
    │   └── Véhicule/
    ├── Canvas/               # Un fichier .canvas par onglet
    ├── Rapport/              # Le rapport, références converties en liens
    └── attachments/          # Fichiers joints
```

Décompressez l'archive puis, dans Obsidian, choisissez **Ouvrir un dossier comme coffre** et sélectionnez le dossier portant le nom du dossier ZN. Les noms de dossiers et de sections suivent la langue de ZeroNeurone.

Au moment de l'export, choisissez le classement des fiches :

- **Un dossier par tag principal** : les fiches sont rangées par **tag principal** (le premier tag de l'élément), un sous-dossier par type d'entité. Les éléments sans tag restent à la racine du dossier des éléments. Pour changer le classement d'un élément, réordonnez ses tags dans le panneau de détail (voir [Tags et propriétés]({{< relref "features/tags-properties" >}})).
- **Dossier à plat** : toutes les fiches dans le même dossier.

Chaque fiche porte en propriétés (frontmatter) les tags, la confiance, l'évaluation, la source, les dates, la position géographique (`location`, compatible avec le plugin Map View), le groupe parent et les propriétés de l'élément ; une propriété cotée est suivie d'une propriété « Téléphone (cotation) » (`B2`, `70%`). Les notes de l'élément forment le corps de la fiche, suivies de ses événements (avec leur cotation et leurs propriétés) et de ses fichiers joints.

Dans les sources (propriété `source`, relations, événements), un lien vers un fichier joint du dossier devient un lien vers sa copie dans `attachments/`. Cela vaut pour les liens `asset:` et pour les liens d'extension qui désignent un fichier, comme les passages surlignés : ces liens ouvrent le PDF à la bonne page (`[[attachments/PV.pdf#page=3|PV.pdf p.3]]`). La propriété `source` est une liste, une entrée par source.

Obsidian ne connaît pas les liens typés. Les relations sont donc écrites de trois façons :

- une section **Relations** dans chaque fiche, avec le libellé, le sens (→, ←, ↔), les dates, la confiance, la source, les propriétés et les notes du lien. Les relations apparaissent dans la vue graphe et dans les rétroliens ;
- une propriété par libellé de relation dans la fiche d'origine (`employé de: [[ACME]]`), interrogeable avec Dataview ou Bases. Une relation sans sens est écrite des deux côtés ;
- un fichier **Canvas** par onglet, qui reproduit la disposition du canvas avec les libellés, les couleurs et le sens des liens. Les groupes deviennent des groupes Canvas, les annotations des cartes de texte.

{{< hint warning >}}
Les fichiers `.canvas` désignent les fiches par leur chemin depuis la racine du coffre. Si vous copiez l'export dans un sous-dossier d'un coffre existant, les fiches et leurs liens fonctionnent, mais les canvas ne trouvent plus leurs fiches.
{{< /hint >}}

---

### GeoJSON

**Format géographique** pour outils SIG.

| Propriété | Valeur |
|-----------|--------|
| Extension | `.geojson` |
| Contenu | FeatureCollection |
| Fichiers joints | ❌ Non inclus |
| Usage | QGIS, ArcGIS, Leaflet, Mapbox |

Contenu :

- **Éléments géolocalisés** → Point
- **Événements géolocalisés** → Point de type `event`, rattaché à son élément (`element`, `elementId`)
- **Liens entre éléments géolocalisés** → LineString

Une propriété cotée est suivie d'un champ « prop_Téléphone (cotation) ». À l'import d'un GeoJSON exporté par ZeroNeurone, cette cotation revient sur la propriété ; les points d'événement sont ignorés.

{{< hint warning >}}
Seuls les éléments et événements avec coordonnées sont exportés.
{{< /hint >}}


---

### DataLake (Parquet)

**Le DataLake en tables**, pour l'analyser hors de ZeroNeurone (DuckDB, pandas, Polars…). Proposé dans **Données** quand le dossier a un DataLake.

| Propriété | Valeur |
|-----------|--------|
| Extension | `.zip` (ZIP standard, simple ou chiffré AES-256) |
| Contenu | `elements.parquet`, `links.parquet` |
| Fichiers joints | ❌ Non inclus |
| Usage | Analyse en SQL ou en Python |

Colonnes :

- **Éléments** : `id`, `label`, `tag`, `lat`, `lng`, `date`, `source`, `notes`, `scope`, puis **une colonne par propriété** du DataLake (vide pour les lignes qui ne l'ont pas)
- **Liens** : `id`, `from`, `to`, `type`, `date`, `lat`, `lng`, `source`, `notes`, `scope`, puis une colonne par propriété
- Une propriété dont toutes les valeurs sont des nombres, des booléens ou des dates devient une colonne de ce type ; les autres sont du texte (un objet ou une liste en JSON)
- Deux propriétés qui ne diffèrent que par les majuscules (`ville`, `Ville`) : la seconde devient `Ville (2)`, comme toute propriété qui porte le nom d'une colonne fixe
- `date_only` vaut vrai quand `date` est un jour calendaire (son minuit UTC) et non un instant. À la réimportation (import en masse), une telle ligne garde son jour (AAAA-MM-JJ) et `date_only` n'est pas conservé comme propriété

Exemple dans DuckDB, après extraction :

```sql
SELECT ville, count(*) FROM 'elements.parquet' GROUP BY ville;
```

Pendant l'export, la fenêtre de progression suit la lecture du DataLake (« DataLake : N % »). L'export caviardé ne s'applique pas au DataLake : l'export reste bloqué tant que **Caviarder** est coché.

**Chiffré avec mot de passe** : un ZIP standard chiffré en AES-256, à ouvrir avec 7-Zip, Keka, The Unarchiver ou bsdtar (l'explorateur de Windows et l'utilitaire d'archive de macOS ne savent pas l'ouvrir). Ce choix est présélectionné quand le stockage de ZeroNeurone est chiffré.

{{< hint warning >}}
**Utilisez une phrase de passe longue et aléatoire.** Le format ZIP AES fixe la transformation du mot de passe en clé à 1 000 itérations (PBKDF2-SHA1), sans réglage possible, contre 200 000 (PBKDF2-SHA256) pour le `.znzip` et 600 000 pour le chiffrement de ZeroNeurone. Qui récupère le fichier peut donc essayer des mots de passe environ 200 fois plus vite que contre un `.znzip`. L'AES-256 reste solide : le point faible est le seul mot de passe.
{{< /hint >}}

---

### PNG (Image)

**Capture visuelle** du canvas.

| Propriété | Valeur |
|-----------|--------|
| Extension | `.png` |
| Contenu | Image bitmap |
| Résolutions | 1x, 2x, 3x, 4x |
| Usage | Rapport, présentation |

L'image reprend la partie du canvas affichée à l'écran, sans la grille ni la minimap, sur fond blanc. Cochez **Fond transparent** pour la poser sur une diapositive ou un document de couleur. En thème sombre, les textes posés directement sur le fond (annotations, libellés de liens) sont clairs : exportez en thème clair pour un document à fond blanc.


---

### SVG (Vectoriel)

**Image vectorielle** éditable.

| Propriété | Valeur |
|-----------|--------|
| Extension | `.svg` |
| Contenu | Graphique vectoriel |
| Usage | Inkscape, Illustrator, impression |

{{< hint info >}}
Format idéal pour l'impression haute qualité et l'édition graphique.
{{< /hint >}}

---

### PDF (Impression)

**Le graphe sur une feuille**, de A0 à A4, à imprimer ou à enregistrer en PDF.

| Propriété | Valeur |
|-----------|--------|
| Extension | `.pdf` (via le navigateur) |
| Contenu | Graphique vectoriel sur fond blanc |
| Formats | A0, A1, A2, A3, A4 |
| Orientation | Auto, Portrait, Paysage |
| Usage | Traceur, affichage mural, dossier papier |

**Exporter** ouvre la fenêtre d'impression du navigateur. Pour obtenir un fichier, choisissez **Enregistrer au format PDF** comme destination. Le graphe est ajusté à la feuille, avec 10 mm de marge. En **Auto**, la feuille est tournée dans le sens du graphe.

Formes, liens et textes restent vectoriels : nets à toute taille. Les images des éléments sont reprises de leurs fichiers d'origine, à la résolution nécessaire pour 300 dpi sur la feuille choisie (4096 pixels au plus). Les autres fichiers joints (PDF, documents) gardent leur miniature.

{{< hint warning >}}
Chrome et Edge respectent le format de feuille. Firefox et Safari peuvent revenir à leur format par défaut : vérifiez le format et l'échelle (100 %) dans la fenêtre d'impression.
{{< /hint >}}

Pour une impression fidèle, laissez les marges sur **Par défaut**. Plus le graphe est étalé, plus il est réduit sur la feuille : sur un grand dossier, préférez un format plus grand ou une vue filtrée.

---

### HTML (Rapport interactif)

**Rapport interactif autonome** avec graphe embarqué.

| Propriété | Valeur |
|-----------|--------|
| Extension | `.html` |
| Contenu | Rapport + graphe SVG + JavaScript |
| Fichiers joints | ❌ Non inclus (miniatures uniquement) |
| Usage | Partage, présentation, consultation hors-ligne |

Fonctionnalités :
- **Navigation bidirectionnelle** : Cliquez sur les références dans le rapport pour zoomer sur le graphe, cliquez sur les nœuds pour défiler vers les références
- **Table des matières** : Sommaire repliable pour les longs rapports
- **Modale infos** : Métadonnées du dossier et statistiques (nombre d'éléments, liens, groupes)
- **Thème clair/sombre** : Basculer entre les modes
- **Export Markdown** : Télécharger le rapport en `.md` (sans liens internes)
- **Pan & zoom** : Naviguer dans le graphe avec la molette et le glisser
- **Recherche** (Ctrl+K) : Recherche par label et tags avec navigation clavier (flèches + Entrée)
- **Filtrage par tags** : Popover dans l'en-tête pour afficher/masquer les nœuds et liens par tag
- **Images embarquées** : Miniatures des fichiers joints affichées dans les formes SVG du graphe
- **Inversion du layout** : Permuter rapport et graphe gauche-droite (mémorisé dans localStorage)
- **Colonnes redimensionnables** : Poignée de glisser entre le panneau rapport et le graphe (15%-85%)

{{< hint info >}}
Accessible depuis le panneau Rapport via l'icône globe.
{{< /hint >}}

---

## Nommage des fichiers

Les fichiers exportés suivent le format :

```
{nom_dossier}_{date}_{heure}.{extension}
```

Exemple : `Affaire_Dupont_2024-01-15_10-30-00.zip`

---


**Voir aussi** : [Importer]({{< relref "import" >}})

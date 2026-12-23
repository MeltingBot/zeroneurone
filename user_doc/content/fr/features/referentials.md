---
title: "DataLakes partagés"
weight: 17
---

# DataLakes partagés

Un **DataLake partagé** est un DataLake commun à tous les dossiers de ce navigateur : un annuaire d'abonnés, un registre de sociétés, une liste d'antennes, importé une fois et consulté depuis chaque enquête. Le [DataLake d'un dossier]({{< relref "datalake" >}}) reste à ce dossier ; un DataLake partagé n'appartient à aucun.

Un dossier ne contient pas les lignes du DataLake partagé. Il en garde des **copies** : les lignes ajoutées à son graphe.

{{< hint info >}}
Comme le DataLake d'un dossier, un DataLake partagé reste dans ce navigateur : il n'est ni envoyé aux collaborateurs, ni visible depuis un autre ordinateur. Pour le transmettre, on l'exporte en archive.
{{< /hint >}}

Les exemples de cette page utilisent trois DataLakes partagés fictifs : un annuaire de 21 000 abonnés, un registre de 6 000 sociétés et 1 800 sites radio.

---

## Créer un DataLake partagé

1. Sur l'accueil, ouvrez l'onglet **DataLakes** (ou le bouton **DataLakes partagés** de la présentation).
2. Cliquez sur **Nouveau DataLake**, saisissez son nom, puis cliquez sur l'icône d'envoi de fichier.
3. Choisissez le fichier (CSV, TSV, TXT, JSON, NDJSON, XLSX, ODS, Parquet) et réglez le mapping comme pour un [import dans le DataLake]({{< relref "../import-export/import" >}}).

Dans le mapping, associez la colonne qui identifie chaque ligne (numéro, SIREN, code du site) à **Identifiant**. Un ré-import reconnaît alors les lignes déjà présentes au lieu de les ajouter en double, et une fusion peut rapprocher deux DataLakes partagés par leur identifiant.

Si vous fermez le mapping sans importer, rien n'est créé.

Les DataLakes ont besoin du stockage NeuroneDB : quand le navigateur le refuse (navigation privée de Safari ou de Firefox, par exemple), l'onglet **DataLakes** n'apparaît pas. Voir [Stockage des données]({{< relref "../reference/data-storage" >}}).

---

## L'onglet DataLakes

{{< screenshot "shared-datalakes-tab.webp" "L'onglet DataLakes de l'accueil et le menu d'une carte" >}}

Une carte par DataLake partagé, avec son nombre d'éléments, de liens et de dossiers qui en ont des copies. La recherche porte sur le nom ; le tri se fait par **Nom** ou par date de création (**Créé**). L'adresse de l'onglet (`?tab=datalakes`) peut se mettre en favori.

Un clic sur la carte ouvre la page du DataLake partagé. Son menu **⋯** propose :

- **Renommer** ;
- **Ré-importer** : ajoute un fichier au DataLake partagé (voir ci-dessous) ;
- **Exporter** et **Supprimer** (voir [Exporter, importer, supprimer](#exporter-importer-supprimer)) ;
- **Fusionner dans un autre DataLake partagé** (grisé tant qu'il n'y en a qu'un ; voir [Fusionner](#fusionner)) ;
- **Cacher en mode discret** (voir [Mode discret](#mode-discret)).

### Ré-importer

Le ré-import passe par le même mapping que la création. On s'en sert pour ajouter un fichier du même genre (les sites 4G après les sites 2G) ou une mise à jour.

Quand une colonne est associée à **Identifiant**, une case apparaît : **Remplacer les éléments déjà présents (même id)**.

- Décochée (par défaut), une ligne dont l'identifiant existe déjà est laissée telle quelle.
- Cochée, elle est réécrite à partir du fichier.

Dans les deux cas, les corrections déjà faites sur les lignes sont gardées.

---

## Page d'un DataLake partagé

{{< screenshot "shared-datalake-page.webp" "La page d'un DataLake partagé : la table et l'onglet Détail" >}}

En haut de la page :

- le **titre**, qui se modifie sur place (**Entrée** ou un clic ailleurs pour valider, **Échap** pour annuler) ;
- au centre, les vues **Graphe**, **Carte** et **Table** (la table par défaut ; le choix est gardé sur cet appareil) ;
- à droite, les icônes **Ré-importer**, **Exporter**, **Fusionner dans un autre DataLake partagé**, **Supprimer** et **Gérer les tags**.

**Retour aux DataLakes** (la flèche à gauche) ramène à l'onglet de l'accueil.

### Table

Une ligne par élément : libellé, tag, puis toutes les propriétés. Le texte entier d'une valeur longue s'affiche au survol.

- La table défile d'un seul tenant, même pour des centaines de milliers de lignes : elle les lit au fur et à mesure, par pages. **Lignes par page** règle la taille de ces pages (50, 100, 250 ou 500). Un repère indique où vous êtes (« Page 2 / 5 · lignes 101–130 »), et une flèche ramène en haut.
- Le bouton **Colonnes** choisit les colonnes affichées (le libellé reste toujours). Glisser un en-tête déplace la colonne, glisser son bord la redimensionne, un double-clic sur le bord l'ajuste au contenu. Au clavier : **Alt + flèches** sur un en-tête pour le déplacer ; flèches sur un bord pour la largeur, **Entrée** pour l'ajuster. Ces réglages sont gardés avec le DataLake partagé.
- Un clic sur une ligne ouvre sa fiche dans l'onglet **Détail**. Au clavier, **↑** et **↓** passent d'une ligne à l'autre, **Entrée** ouvre la ligne.
- Les dates avec heure s'affichent à l'heure locale. Une date sans heure (`19/11/1987`) reste un jour, le même dans tous les fuseaux. La valeur brute est dans l'infobulle.

### Carte et graphe

{{< screenshot "shared-datalake-map.webp" "Vue Carte : 1 800 sites radio colorés par tag" >}}

La **Carte** montre les lignes qui ont une position : une à une quand elles sont peu nombreuses, en densité au-delà, colorées par tag. Le survol donne le libellé, un clic ouvre la fiche. Des points superposés ouvrent d'abord leur liste. L'icône **Carte** est grisée (« Aucune position ») tant qu'aucune ligne n'a de position.

Le **Graphe** dessine les lignes et leurs liens comme le canevas du DataLake d'un dossier, en lecture seule. La barre en haut à gauche choisit la disposition (**Grille**, **Géographique**, **Liens**, **Îlots**, selon les données) et les tags. **Maj + glisser** liste les lignes d'un rectangle. L'icône **Graphe** est grisée tant que le DataLake partagé est vide.

La fiche ouverte suit d'une vue à l'autre : la carte et le graphe se centrent sur sa ligne, la table l'épingle sous les en-têtes.

### Rechercher et filtrer

- La **recherche** au-dessus de la table lit les mêmes champs que la recherche d'un dossier, les lignes les plus pertinentes d'abord.
- Les **tags** de l'onglet **Détail** filtrent la table, la carte et le graphe (voir plus bas).
- L'onglet **Requête** (icône `</>`) est le panneau de [requêtes]({{< relref "features/queries/reference" >}}) d'un dossier, en modes guidé, visuel et texte, visé sur ce DataLake partagé. La table, la carte et le graphe ne montrent plus que les lignes trouvées. Au-delà de 200 000 résultats, un triangle signale des résultats partiels. **Effacer** revient à toutes les lignes.

Une requête remplace la recherche et les tags : chercher du texte ou choisir un tag y met fin. Les actions propres à un dossier (requêtes enregistrées, ajout au graphe) n'y sont pas.

### Onglet Détail

Le panneau de droite se redimensionne en glissant son bord gauche et se replie en barre d'icônes. L'onglet **Détail** montre les compteurs (éléments, liens, dossiers), puis :

- **Infos** : date de création, date du dernier import ou de la dernière fusion, taille sur disque, date des statistiques (avec le bouton **Recalculer**), et le stockage : **Chiffrée (AES-256)** ou **Compressée, sans chiffrement**.
- **Tags** : une barre par tag, à la taille de son nombre de lignes (les trente plus gros). Un clic sur une barre limite les vues à ce tag ; plusieurs tags se cumulent, huit au plus ; un second clic le retire. La pastille avant le nom donne la couleur du tag : un clic dessus ouvre ce tag dans **Gérer les tags** pour la changer (la couleur vaut pour tous les dossiers).
- **Propriétés** : pour chaque propriété, la part des lignes où elle est renseignée (**%**) et le nombre de valeurs distinctes (**#**, précédé de « ≥ » au-delà de 10 000). Une loupe marque les propriétés que la recherche lit.
- **Dossiers** : les dossiers qui ont des copies, avec leur nombre. Un clic ouvre le dossier.

Les statistiques (tags et propriétés) sont calculées à l'import et gardées avec le DataLake partagé : la page s'affiche tout de suite. Après toute modification des lignes (correction, suppression, écriture par un plugin), elles sont marquées **Obsolètes** (triangle à côté de leur date) jusqu'à ce que vous cliquiez sur **Recalculer**, qui relit tout le DataLake partagé.

Si la base du DataLake partagé est illisible sur cet appareil, la page propose **Tenter de récupérer le DataLake** à la place de la table.

---

## Depuis un dossier

{{< screenshot "shared-datalake-dossier-menu.webp" "Dans un dossier, le bouton DataLake liste le DataLake du dossier et les DataLakes partagés" >}}

Dès qu'un DataLake partagé existe, le bouton **DataLake** de la barre d'onglets ouvre un menu : **DataLake du dossier** (si le dossier en a un), puis les DataLakes partagés par leur nom. Le bouton affiche ensuite le nom du DataLake ouvert.

Un DataLake partagé s'utilise alors comme le [DataLake du dossier]({{< relref "datalake" >}}) : canevas, carte, chronologie, matrice, recherche et requêtes.

- **Ajouter au graphe** copie les lignes choisies dans le graphe du dossier. Une copie porte la propriété `DataLakeRef`, qui désigne son DataLake partagé.
- **Modifier** (fiche d'une ligne) ou **Modifier les éléments trouvés** (après une requête) corrige le DataLake partagé, pour tous les dossiers. Si le dossier a une copie de ces lignes, la case **Aussi dans le graphe** corrige aussi la copie ; elle est décochée par défaut.
- Supprimer des lignes ou vider un DataLake partagé n'est pas possible depuis un dossier : d'autres dossiers peuvent en avoir des copies.

---

## Copies à réaligner

À l'ouverture d'un dossier, ZeroNeurone compare ses copies aux lignes de leur DataLake partagé. Si des lignes ont changé (correction depuis un autre dossier, ré-import, archive importée), un avis l'indique : « 1 copie diffère de son DataLake partagé ». **Voir** ouvre la fenêtre **Copies à réaligner**.

{{< screenshot "shared-datalake-realign.webp" "Une ligne de l'annuaire corrigée depuis un autre dossier" 640 >}}

- Pour chaque copie, les champs qui diffèrent : la valeur de la **Copie**, celle du **DataLake partagé**, et le dossier d'où vient la correction (« Corrigé depuis… »).
- Rien n'est coché au départ : une copie modifiée à la main dans le graphe apparaît aussi, et la réaligner effacerait cette modification. **Tout** coche l'ensemble.
- **Réaligner** remplace les champs des copies cochées par ceux du DataLake partagé. **Ctrl+Z** l'annule.
- **Ignorer** garde les copies cochées telles quelles : elles ne sont plus signalées tant que leur ligne ne change pas.
- Les copies dont la ligne n'est plus dans le DataLake partagé sont comptées à part.

Le dossier d'où vient la correction peut lui-même afficher l'avis : c'est le cas quand la case **Aussi dans le graphe** n'était pas cochée.

---

## Fusionner

**Fusionner dans un autre DataLake partagé** reprend les lignes et les liens d'un DataLake partagé dans un autre.

{{< screenshot "shared-datalake-merge.webp" "Fusion du registre des sociétés" 360 >}}

- **Dans** : le DataLake partagé de destination.
- **Rapprocher par** : **Identifiant**, **Libellé et tag**, ou une propriété. Une ligne qui en rejoint une de la destination la complète : seuls les champs et propriétés qui lui manquent sont ajoutés. Les autres lignes sont copiées.
- La fenêtre compte les lignes et les liens rapprochés. Quand la valeur est portée par plusieurs lignes de la destination, la ligne de la source est copiée sans rapprochement ; ces cas sont comptés à part.
- La case **Supprimer « … » après la fusion** n'apparaît que si aucun dossier n'a de copie de la source. Sinon la source est conservée, et la fenêtre nomme les dossiers qui l'utilisent : leurs copies restent reliées à elle.

---

## Exporter, importer, supprimer

Depuis le menu d'une carte, ou depuis les icônes de la page :

- **Exporter** produit une archive du DataLake partagé (ses lignes et leurs liens), compressée (`.zip`) ou chiffrée par mot de passe (`.znzip`).
- **Importer** (bouton en haut de l'onglet **DataLakes**) lit une archive `.zip` ou `.znzip` et recrée le DataLake partagé dans ce navigateur, avec le même identifiant : les copies des dossiers le retrouvent. Une archive chiffrée demande son mot de passe. Si ce DataLake partagé est déjà là, ZeroNeurone propose de **Remplacer** ses lignes ; les copies sont vérifiées à la prochaine ouverture de chaque dossier.
- **Supprimer** liste les dossiers qui ont des copies et propose de l'**Exporter** d'abord. Les copies restent dans les graphes, sans leur DataLake partagé.

Les deux sortes d'archive ne se mélangent pas. Celle d'un DataLake partagé ne s'importe pas comme un dossier : ZeroNeurone la refuse et renvoie à l'onglet **DataLakes**. Celle du DataLake d'un dossier est refusée par l'onglet **DataLakes** : elle s'importe depuis son dossier.

### Dossier exporté avec des copies

L'export ZIP d'un dossier contient ses copies et le nom des DataLakes partagés d'où elles viennent, pas les DataLakes partagés eux-mêmes. À l'import dans un autre navigateur, un avertissement nomme les DataLakes partagés absents. Les copies sont gardées ; importez l'archive du DataLake partagé pour les relier à nouveau.

---

## Mode discret

Un DataLake partagé se cache comme un dossier : menu **⋯** de sa carte, **Cacher en mode discret**. Quand le **Mode discret** de l'en-tête est actif, sa carte devient une barre grise (« DataLake caché »), la recherche ne le trouve pas, et la fenêtre de fusion le nomme « DataLake caché ». Sa page s'ouvre toujours depuis la carte. Voir [Mode discret]({{< relref "../getting-started/first-investigation#mode-discret" >}}).

---

## Plusieurs onglets

Un DataLake partagé peut être ouvert dans plusieurs onglets du navigateur à la fois. Tant que sa page est affichée, l'onglet le garde ouvert ; ailleurs, un onglet le libère 5 secondes après sa dernière lecture, ou dès qu'il passe en arrière-plan, et le rouvre tout seul ensuite.

La suppression, le remplacement des lignes et le changement de chiffrement demandent qu'aucun autre onglet ne l'utilise. Si ZeroNeurone refuse pour cette raison (« ouvert dans un autre onglet »), fermez les autres onglets de ZeroNeurone et recommencez : rien n'a été modifié.

Quand le [chiffrement at-rest]({{< relref "encryption" >}}) est activé, les DataLakes partagés sont chiffrés comme les dossiers.

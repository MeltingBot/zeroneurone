---
title: "DataLakes partagés"
weight: 16
---

# DataLakes partagés

Un **DataLake partagé** est un DataLake commun à tous les dossiers de ce navigateur : une liste d'entreprises, d'adresses, d'abonnés, importée une fois et consultée depuis chaque enquête. Le DataLake d'un dossier reste à ce dossier ; un DataLake partagé n'appartient à aucun.

Un dossier ne contient pas les lignes du DataLake partagé. Il en garde des **copies** : les lignes ajoutées à son graphe.

---

## Créer un DataLake partagé

1. Sur l'accueil, ouvrez l'onglet **DataLakes** (ou le bouton **DataLakes partagés** de la présentation).
2. Cliquez sur **Nouveau DataLake**, saisissez le nom, puis cliquez sur **Fichier…**.
3. Choisissez le fichier (CSV, TSV, JSON, XLSX, ODS, Parquet) et réglez le mapping comme pour un import dans le DataLake.

L'onglet **DataLakes** montre une carte par DataLake partagé, avec son nombre d'éléments et de liens, et le nombre de dossiers qui en ont des copies. Il se recherche par nom et se trie par nom ou par date de création. L'adresse de l'onglet (`?tab=datalakes`) peut être mise en favori.

Le menu **Actions du DataLake** de chaque carte donne accès à Renommer, Ré-importer, Exporter, Fusionner et Supprimer.

**Ré-importer** ajoute un fichier à un DataLake partagé existant. Les corrections déjà faites sur ses lignes sont gardées.

---

## Page d'un DataLake partagé

Un clic sur une carte ouvre la page du DataLake partagé. Elle contient :

- le titre, qui se modifie sur place (**Entrée** ou sortie du champ pour valider, **Échap** pour annuler) ;
- les actions Ré-importer, Exporter, Fusionner et Supprimer, en icônes ;
- le tableau de ses lignes, sur toute la largeur : libellé, tag, puis toutes les propriétés (les valeurs longues sont coupées, le texte entier s'affiche au survol). Il défile sans interruption : les lignes se lisent par tranches (50, 100, 250 ou 500, au choix) quand on approche du bas, seules les lignes à l'écran sont dessinées, et les tranches éloignées sont libérées puis relues au retour, si bien qu'un grand DataLake partagé n'est jamais chargé en entier. Un repère indique la page et les lignes à l'écran (« Page 2 / 5 · lignes 101–130 ») ; le nombre de pages n'apparaît que s'il est connu (aucune recherche en cours, ou fin du tableau atteinte). Le bouton en haut ramène au début ;
- les colonnes se règlent depuis le tableau : le bouton **Colonnes** coche celles qui s'affichent (le libellé reste toujours), glisser un en-tête déplace la colonne (au clavier : Alt + flèches sur l'en-tête, ou les flèches haut/bas du menu), glisser son bord droit la redimensionne (au clavier : flèches sur le bord, Entrée pour la largeur automatique ; double-clic : largeur automatique). Ces réglages et la taille des tranches sont gardés pour chaque DataLake partagé, dans sa base (chiffrés avec elle) ; une propriété qui apparaît plus tard s'ajoute à la fin. Une date ISO avec fuseau (`1987-11-18T23:00:00.000Z`) s'affiche à l'heure locale (la date seule à minuit local) ; une date sans heure (`1987-11-19`) s'affiche telle quelle. À l'import en masse, une date sans heure (`19/11/1987`) est gardée comme un jour calendaire (`1987-11-19`), identique dans tous les fuseaux, et date la ligne à minuit UTC de ce jour, avec un repère à côté indiquant que c'est un jour ; une date avec heure reste un instant, enregistré tel quel. Un DataLake importé avant cette version garde ses valeurs et n'a pas de repères : les dates de ses lignes se lisent comme des instants (ses dates sans heure sont des instants à minuit local de l'importateur), à réimporter pour les corriger. La valeur brute reste dans l'infobulle de la cellule ;
- trois boutons en haut, au centre, pour passer du **graphe** à la **carte** ou au tableau (le tableau est la vue par défaut ; le choix est gardé sur cet appareil). La carte reprend le calque DataLake de la carte d'un dossier : les lignes une à une quand elles sont peu nombreuses, leur densité au-delà, colorées par tag ; le survol montre le libellé. Un clic sur un point ouvre sa fiche en lecture seule dans l'onglet **Détail**, à la place des infos du DataLake ; des points superposés ouvrent d'abord leur liste, triée par date. Un fil en haut de l'onglet ramène à la liste ou au DataLake, et des flèches passent d'une ligne du lieu à l'autre. La fiche reste ouverte d'une vue à l'autre : la carte et le graphe s'ouvrent alors sur sa ligne, assez près pour la cliquer, et le tableau l'épingle sous ses en-têtes, surlignée (elle l'est aussi à sa place). Le tag choisi et la requête active limitent la carte à leurs lignes. L'icône Carte est grisée tant qu'aucune ligne n'a de position . Le **graphe** reprend la couche DataLake du canevas d'un dossier, en lecture seule : les lignes une à une ou leur densité, les liens, et les dispositions grille, carte, liens et îlots (calculées à la demande, comme dans un dossier) choisies dans la barre en haut à gauche, avec le tag. Un clic sur un point ouvre sa fiche dans l'onglet **Détail**, et Maj + glisser liste les lignes du rectangle ; la requête active et le tag limitent le graphe à leurs lignes. L'icône Graphe est grisée tant que le DataLake est vide ;
- une zone de recherche au-dessus du tableau : elle lit les mêmes champs que la recherche des dossiers, les lignes les plus pertinentes d'abord ;
- l'onglet **Requête** du panneau de droite : le même panneau que celui d'un dossier (modes guidé, visuel et texte, même syntaxe et même autocomplétion ; voir [Référence des requêtes]({{< relref "features/queries/reference" >}})), visé sur ce DataLake partagé. Il montre l'état de la requête (index en construction, lecture pas à pas avec bouton d'arrêt, refus) et le nombre de lignes trouvées ; le tableau n'affiche que ces lignes. Au-delà de 200 000 résultats, ou si la lecture est arrêtée, un triangle d'avertissement signale des résultats partiels. La requête reste active sous l'onglet **Détail** et panneau replié (un point la signale sur l'onglet) ; la croix du panneau revient au tableau complet. Les actions propres à un dossier (requêtes enregistrées, ajout au graphe, sélection) n'y figurent pas, et une requête sur les liens ne montre aucun élément (le tableau ne liste que les éléments). La requête remplace la recherche et le tag tant qu'elle est active : chercher du texte ou choisir un tag y met fin ;
- à droite, un panneau à onglets comme celui d'un dossier (largeur réglable en glissant son bord gauche, repli en barre d'icônes). L'onglet **Détail** montre les compteurs, les informations de la base, les tags, les propriétés, et les dossiers qui en ont des copies (avec le nombre de copies ; un clic ouvre le dossier).

**Tags.** Une barre par tag, proportionnelle à son nombre d'éléments (les trente plus gros sont listés). Un clic sur une barre limite le tableau à ce tag ; un nouveau clic sur la barre, ou sur la croix du tag affiché au-dessus du tableau, lève le filtre. Il se combine avec la recherche, mais met fin à une requête active. La pastille avant le nom montre la couleur du tag, celle de son tag dans **Gérer les tags** (commune à tous les dossiers) ; un clic dessus l'ouvre pour la changer, et le crée s'il n'existe pas. La carte et le graphe prennent cette couleur.

**Propriétés.** Pour chaque propriété, la part des lignes où elle est renseignée et le nombre de valeurs distinctes. Une propriété qui contient une liste compte sa ligne une fois ; un nombre et son texte (30007, « 30007 ») sont une seule valeur. Au-delà de 10 000 valeurs distinctes, le nombre est précédé de « ≥ ». Une loupe marque les propriétés que la recherche lit.

**Statistiques.** Les tags et les propriétés sont comptés sur tout le DataLake partagé pendant l'import, puis conservés dans sa base (chiffrés avec elle) : la page les affiche tout de suite, même pour plusieurs centaines de milliers de lignes. Leur date figure dans les infos. Toute modification des lignes (correction, suppression, écriture par un plugin) les marque périmées : elles restent affichées avec un triangle d'avertissement, jusqu'au recalcul par le bouton **Recalculer** (un parcours de tout le DataLake). Un DataLake créé avant cette version les calcule une fois, à la première ouverture de sa page.

**Infos.** Date de création, date du dernier import ou de la dernière fusion (vide pour un DataLake partagé créé avant que cette date soit conservée), taille sur disque quand le navigateur sait la donner, date des statistiques (avec le bouton de recalcul), base chiffrée ou non.

**Retour aux DataLakes** ramène à l'onglet. Après une suppression, ou une fusion qui supprime la source, la page se referme sur la liste ou sur le DataLake de destination.

Si la base du DataLake partagé est illisible, la page propose sa récupération à la place du tableau.

---

## Consulter un DataLake partagé depuis un dossier

Dès qu'un DataLake partagé existe, le bouton **DataLake** de la barre d'onglets ouvre un menu : **DataLake du dossier** (si le dossier en a un), puis les DataLakes partagés par leur nom. Le bouton affiche le nom du DataLake partagé ouvert.

Le DataLake partagé s'utilise comme le DataLake du dossier : panneau DataLake, canevas, carte, chronologie, matrice et requêtes ZNQuery.

- **Ajouter au graphe** copie les lignes choisies dans le graphe du dossier. Une copie porte la propriété `DataLakeRef`, qui désigne son DataLake partagé.
- **Corriger** une ligne (fiche, correction en masse depuis une requête) modifie le DataLake partagé pour tous les dossiers. La correction est reportée sur les copies du dossier ouvert.
- Supprimer des lignes ou vider le DataLake partagé n'est pas possible depuis un dossier : d'autres dossiers peuvent en avoir des copies.

---

## Copies à réaligner

À l'ouverture d'un dossier, ZeroNeurone compare ses copies aux lignes de leur DataLake partagé. Si des lignes ont changé depuis (correction faite depuis un autre dossier, ré-import, archive importée), un avis l'indique : « N copies diffèrent de leur DataLake partagé ». **Voir** ouvre la fenêtre **Copies à réaligner**.

- Pour chaque copie, les champs qui diffèrent : la valeur de la **Copie**, celle du **DataLake partagé**, et le dossier d'où vient la correction.
- Rien n'est coché au départ : une copie modifiée à la main dans le graphe apparaît aussi, et la réaligner écraserait cette modification.
- **Réaligner** remplace les champs des copies cochées par ceux du DataLake partagé. **Ctrl+Z** l'annule.
- **Ignorer** garde les copies cochées telles quelles. Elles ne sont plus signalées tant que leur ligne ne change pas.
- Les copies dont la ligne n'est plus dans le DataLake partagé sont comptées à part.

---

## Exporter, importer, supprimer

Depuis une carte, ou depuis la page du DataLake partagé :

- **Exporter** produit une archive du DataLake partagé (ses lignes et leurs liens), en clair (`.zip`) ou chiffrée par mot de passe (`.znzip`).
- **Importer une archive…** (bouton de l'onglet **DataLakes**) recrée le DataLake partagé dans un autre navigateur, avec le même identifiant : les copies des dossiers le retrouvent. Si le DataLake partagé est déjà là, ZeroNeurone propose de **Remplacer** ses lignes ; les copies sont alors vérifiées à la prochaine ouverture de chaque dossier.
- **Fusionner** reprend les lignes d'un DataLake partagé dans un autre, et peut supprimer la source ensuite.
- **Supprimer** liste les dossiers qui en ont des copies et propose de l'exporter d'abord. Les copies restent dans les graphes, sans leur DataLake partagé.

L'archive d'un DataLake partagé ne s'importe pas comme un dossier ni comme le DataLake d'un dossier : ZeroNeurone la refuse et indique d'utiliser l'onglet **DataLakes** de l'accueil.

### Dossier exporté avec des copies

L'export ZIP d'un dossier contient ses copies et le nom des DataLakes partagés d'où elles viennent, pas les DataLakes partagés eux-mêmes. À l'import dans un autre navigateur, un avertissement nomme les DataLakes partagés absents. Les copies sont gardées ; importez l'archive du DataLake partagé pour les relier à nouveau.

---

## Plusieurs onglets

Un DataLake partagé peut être ouvert depuis plusieurs onglets à la fois. Un onglet le libère 5 secondes après sa dernière lecture, ou dès qu'il passe en arrière-plan, et le rouvre tout seul à la lecture suivante. Sa suppression, le remplacement de ses lignes et le changement de chiffrement demandent qu'aucun autre onglet de ZeroNeurone ne l'utilise : si ZeroNeurone refuse une action pour cette raison, réessayez une fois l'autre onglet libéré, ou fermez-le.

Quand le chiffrement at-rest est activé, les DataLakes partagés sont chiffrés comme les dossiers.

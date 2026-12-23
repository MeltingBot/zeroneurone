---
title: "DataLake"
weight: 3
---

# DataLake

Les gros volumes : le DataLake d'un dossier et les DataLakes partagés entre dossiers.

---

## DataLake du dossier

### C'est quoi le DataLake ?

Le coffre à données en vrac de votre dossier. Un relevé de 30 000 appels, un annuaire de 200 000 abonnés : ça ne va pas dans le graphe, ça va dans le DataLake. Les lignes restent sur le disque, vous cherchez dedans, et vous ne copiez dans le graphe que ce qui compte. Détails dans [DataLake]({{< relref "/features/datalake" >}}).

### Quand est-ce que je m'en sers ?

Dès que le fichier est gros. Au-delà de 20 000 lignes, l'import propose **Destination** : *Canevas* ou *DataLake*. Le DataLake est conseillé à partir de là, et obligatoire au-delà de 100 000.

### L'import ne me propose pas le DataLake

Trois suspects :

- moins de 20 000 lignes : le fichier va dans le graphe, tout simplement ;
- le dossier est encore dans l'ancien stockage (une icône le signale sur sa carte) : acceptez la migration vers NeuroneDB que propose l'import ;
- navigation privée : Safari et Firefox y refusent le stockage de fichiers, donc pas de DataLake.

### J'ai importé l'annuaire puis les appels, et les numéros sont en double

L'import des appels ne retrouve les numéros de l'annuaire que si l'annuaire les a déclarés comme **Identifiant**. À l'import de l'annuaire, réglez la colonne du numéro sur *Identifiant*, puis importez les appels : chaque appel se branche sur l'abonné.

### Je me suis trompé d'import, Ctrl+Z ?

Non : un import dans le DataLake ne s'annule pas. **Vider le DataLake** (la corbeille en haut du panneau DataLake) repart de zéro, puis réimportez. Votre graphe, lui, ne bouge pas.

### Ctrl+K ne trouve pas mes lignes

Normal : **Ctrl+K** cherche dans le graphe. Pour le DataLake, c'est le champ **Rechercher** du panneau DataLake, la matrice, ou une requête avec la cible **DataLake**.

### Je vois des pâtés de couleur au lieu de points

C'est la densité : au-delà de 4 000 points à l'écran, le canevas compte au lieu de dessiner. Zoomez, les points reviennent.

### Comment je sors un numéro du DataLake ?

Ouvrez sa fiche (recherche, clic sur un point, matrice, chronologie...), cochez les correspondants qui vous intéressent, **Ajouter au graphe**. Leurs liens suivent. Un **Ctrl+Z** annule tout l'ajout. 500 éléments au plus à la fois : le graphe reste un graphe d'analyse.

### Mes collègues voient mon DataLake ?

Non. Il reste dans votre navigateur, même en session partagée. Ce que vous ajoutez au graphe, en revanche, part en collab comme le reste. Pour leur passer le DataLake : export ZIP du dossier, il est dedans.

### J'ai tapé ma requête sur le DataLake, il ne se passe rien

Sur le DataLake, une requête attend qu'on la lance : **Exécuter** (le triangle en haut du panneau) ou **Ctrl+Entrée**. Sur le graphe, elle s'applique dès qu'elle est valide ; sur des centaines de milliers de lignes, on évite de tout relire à chaque lettre.

### Je veux juste les appels d'un numéro en mars, sans apprendre la syntaxe

Mode **Guidé** du panneau **Requête** : **Quoi** = Liens, **Qui** = le numéro, **Quand** = du 1er au 31 mars, puis **Exécuter**. La requête s'écrit en dessous ; copiez-la si vous voulez la retoucher en mode Texte. Voir [Mode Guidé]({{< relref "/features/queries#mode-guidé" >}}).

### Combien d'abonnés par opérateur ?

Une requête sur les abonnés, puis **Regrouper par…** (l'histogramme au-dessus des résultats) et le champ `operateur` : une ligne par valeur, avec son nombre. Un clic sur une ligne restreint la requête à cette valeur. Pour des sommes ou des moyennes, il faut sortir le DataLake en Parquet.

### La première requête est lente ?

La première sur un champ, oui : ZeroNeurone construit son index (« Indexation » s'affiche). Les suivantes en profitent. Ordres de grandeur dans [Limites et performances]({{< relref "/reference/performance" >}}).

---

## DataLakes partagés

### DataLake du dossier ou DataLake partagé ?

Le DataLake du dossier, c'est le relevé d'appels de *cette* affaire. Le DataLake partagé, c'est l'annuaire, le registre des sociétés, la liste des antennes : ce qui resservira dans la prochaine. On l'importe une fois depuis l'onglet **DataLakes** de l'accueil, puis chaque dossier l'ouvre par son bouton **DataLake**. Détails dans [DataLakes partagés]({{< relref "/features/referentials" >}}).

### Je ré-importe l'annuaire mis à jour, je perds mes corrections ?

Non, elles restent. Par défaut, une ligne déjà présente (même identifiant) n'est pas touchée et les nouvelles s'ajoutent. Cochez **Remplacer les éléments déjà présents (même id)** pour réécrire les lignes depuis le fichier. La case n'apparaît que si une colonne est réglée sur **Identifiant** : encore une bonne raison de le faire dès la création.

### J'ai corrigé une ligne d'un DataLake partagé : les autres dossiers suivent ?

La ligne, oui : elle est corrigée pour tout le monde. Les copies dans les graphes des autres dossiers, non : personne ne touche à votre graphe dans votre dos. À l'ouverture de ces dossiers, un avis signale les copies qui diffèrent ; **Voir**, on coche ce qu'on veut suivre, **Réaligner**. Ou **Ignorer**.

### Mon dossier me dit qu'une copie diffère, alors que c'est moi qui ai corrigé

La case **Aussi dans le graphe** était décochée : vous avez corrigé le DataLake partagé, pas la copie de votre graphe. **Voir**, cochez, **Réaligner**, et c'est rangé.

### J'ai deux annuaires qui se recoupent

Menu **⋯** de l'un → **Fusionner dans un autre DataLake partagé**, en rapprochant par **Identifiant** (ou par la propriété du numéro). Les lignes communes se complètent, les autres s'ajoutent. La source ne se supprime dans la foulée que si aucun dossier ne s'en sert.

### Je passe un DataLake partagé à un collègue comment ?

Menu **⋯** de sa carte → **Exporter**, en `.znzip` si ça voyage. Le collègue fait **Importer** dans son onglet **DataLakes**. Le DataLake partagé garde son identifiant : si vous lui passez aussi vos dossiers, leurs copies le retrouvent.

### J'importe un dossier et on me dit qu'il manque un DataLake partagé

L'archive d'un dossier emporte ses copies, pas les DataLakes partagés d'où elles viennent. Rien n'est perdu : importez l'archive du DataLake partagé (onglet **DataLakes** → **Importer**) et les copies s'y rebranchent.

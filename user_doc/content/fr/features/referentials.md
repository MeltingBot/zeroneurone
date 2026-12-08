---
title: "DataLakes partagés"
weight: 16
---

# DataLakes partagés

Un **DataLake partagé** est un DataLake commun à tous les dossiers de ce navigateur : une liste d'entreprises, d'adresses, d'abonnés, importée une fois et consultée depuis chaque enquête. Le DataLake d'un dossier reste à ce dossier ; un DataLake partagé n'appartient à aucun.

Un dossier ne contient pas les lignes du DataLake partagé. Il en garde des **copies** : les lignes ajoutées à son graphe.

---

## Créer un DataLake partagé

1. Sur l'accueil, cliquez sur **DataLakes partagés**.
2. Saisissez le **Nom du nouveau DataLake partagé**, puis cliquez sur **Fichier…**.
3. Choisissez le fichier (CSV, TSV, JSON, XLSX, ODS, Parquet) et réglez le mapping comme pour un import dans le DataLake.

La fenêtre **DataLakes partagés** liste chaque DataLake partagé avec son nombre d'éléments et de liens, et le nombre de dossiers qui en ont des copies.

**Ré-importer** ajoute un fichier à un DataLake partagé existant. Les corrections déjà faites sur ses lignes sont gardées.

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

Depuis la fenêtre **DataLakes partagés** :

- **Exporter** produit une archive du DataLake partagé (ses lignes et leurs liens), en clair (`.zip`) ou chiffrée par mot de passe (`.znzip`).
- **Importer une archive…** recrée le DataLake partagé dans un autre navigateur, avec le même identifiant : les copies des dossiers le retrouvent. Si le DataLake partagé est déjà là, ZeroNeurone propose de **Remplacer** ses lignes ; les copies sont alors vérifiées à la prochaine ouverture de chaque dossier.
- **Supprimer** liste les dossiers qui en ont des copies et propose de l'exporter d'abord. Les copies restent dans les graphes, sans leur DataLake partagé.

L'archive d'un DataLake partagé ne s'importe pas comme un dossier ni comme le DataLake d'un dossier : ZeroNeurone la refuse et indique d'utiliser la fenêtre **DataLakes partagés**.

### Dossier exporté avec des copies

L'export ZIP d'un dossier contient ses copies et le nom des DataLakes partagés d'où elles viennent, pas les DataLakes partagés eux-mêmes. À l'import dans un autre navigateur, un avertissement nomme les DataLakes partagés absents. Les copies sont gardées ; importez l'archive du DataLake partagé pour les relier à nouveau.

---

## Plusieurs onglets

Un DataLake partagé peut être ouvert depuis plusieurs onglets à la fois. Sa suppression et le remplacement de ses lignes demandent qu'aucun autre onglet de ZeroNeurone ne l'utilise : fermez les autres onglets si ZeroNeurone l'indique.

Quand le chiffrement at-rest est activé, les DataLakes partagés sont chiffrés comme les dossiers.

---
title: "Premier dossier"
weight: 1
---

# Créer votre premier dossier

Un **dossier** dans ZeroNeurone est un espace de travail complet contenant vos éléments, liens, vues et fichiers joints.

{{< screenshot "dossier-list.webp" "Liste des dossiers" >}}

## Créer un dossier

1. Depuis la page d'accueil, cliquez sur **Nouveau dossier**
2. Donnez un nom à votre dossier
3. (Optionnel) Ajoutez une description


## Ouvrir un dossier existant

Cliquez sur une carte de dossier dans la liste pour l'ouvrir. Sur la page de présentation, **Reprendre** liste les trois derniers dossiers modifiés (les archivés et ceux cachés en mode discret en sont exclus) : un clic ouvre le dossier.

Un dossier ne s'ouvre que dans un onglet du navigateur à la fois. Ouvert dans un second onglet, il y est refusé ; **Ouvrir ici** le récupère, et l'onglet qui le tenait revient à l'accueil. Voir [Un dossier, un onglet]({{< relref "../reference/data-storage#un-dossier-un-onglet" >}}).


## Organiser vos dossiers

### Recherche et filtres

La barre de recherche permet de filtrer les dossiers par nom ou description. Combinez avec des filtres par tags pour retrouver rapidement vos dossiers. Appuyez sur `/` n'importe où dans la liste pour placer le curseur dans la recherche. Les onglets indiquent le nombre de dossiers et de DataLakes.

### Grille ou liste

{{< screenshot "dossier-list-view.webp" "Vue liste : les favoris en tête, deux dossiers cachés en mode discret (œil barré)" >}}

Deux boutons à côté de la recherche basculent entre la grille de cartes et une liste dense, une ligne par dossier avec le même menu. Le choix est conservé sur cet appareil. Les favoris sont groupés dans les deux vues.

### Tags de dossier

Associez des tags à vos dossiers pour les organiser par thème, client, statut, etc.

1. Cliquez sur le menu **⋯** d'une carte
2. Sélectionnez **Gérer les tags**
3. Ajoutez des tags existants ou créez-en de nouveaux
4. Les tags ajoutés servent de filtres sur la page d'accueil

Exemples de tags utiles :
- Par statut : `En cours`, `Archivé`, `Urgent`
- Par thème : `Cyber`, `Fraude`, `RH`
- Par client : `Client-A`, `Projet-X`

### Favoris

Cliquez sur l'étoile d'une carte pour marquer un dossier comme favori. Les favoris apparaissent en premier dans la liste, groupés sous **Favoris**, les autres dossiers sous **Autres**. Une petite icône de deux personnes marque un dossier partagé en collaboration.

### Tri

Utilisez le sélecteur de tri pour ordonner vos dossiers :
- **Récent** — Par date de modification (défaut)
- **Créé** — Par date de création
- **Nom** — Alphabétique

### Archivage

Archivez les dossiers terminés ou inactifs pour alléger la page d'accueil sans les supprimer.

1. Cliquez sur le menu **⋯** d'une carte
2. Sélectionnez **Archiver**
3. Le dossier disparaît de la liste par défaut

Pour afficher les dossiers archivés, cliquez sur le bouton **Archivés (N)** dans la barre d'outils. Les dossiers archivés apparaissent avec une opacité réduite et un badge « Archivé ».

Pour désarchiver un dossier, ouvrez le menu **⋯** et sélectionnez **Désarchiver**.

### Mode discret

{{< screenshot "dossier-discreet.webp" "Mode discret actif : les dossiers cachés deviennent des barres grises" >}}

Pour montrer ZeroNeurone (démonstration, écran partagé) sans montrer certains dossiers : menu **⋯** d'une carte, **Cacher en mode discret** (un petit œil barré marque la carte). Le bouton **Mode discret** de l'en-tête (œil) active le masquage : les dossiers cachés restent à leur place, leur nom, tags, compteurs et dates remplacés par des barres grises ; cliquer la carte ouvre toujours le dossier.

En mode discret, la recherche et le filtre par tag ne trouvent pas les dossiers cachés, le filtre ne propose pas leurs tags, et la liste des dossiers d'un DataLake les masque aussi. Un dossier caché, trié par nom passe après les autres. Le menu **⋯** d'une carte masquée ne propose que **Montrer en mode discret** et l'archivage. Dans un dossier ouvert, rien ne change.

Un DataLake se cache de la même façon : menu **⋯** de sa carte, **Cacher en mode discret**. En mode discret, sa carte devient une barre grise, la recherche ne le trouve pas, et le choix de la cible d'une fusion le nomme « DataLake caché ». Sa page s'ouvre toujours depuis la carte.

Le repère et le mode sont des préférences de cet appareil : ils ne figurent ni dans un export, ni dans une sauvegarde, ni dans une session partagée.


## Actions sur un dossier

Cliquez sur le menu **⋯** d'une carte pour :

- **Renommer** — Modifier le nom et la description
- **Gérer les tags** — Ajouter ou supprimer des tags
- **Exporter ZIP** — Sauvegarder en archive ZIP
- **Archiver / Désarchiver** — Masquer ou rétablir un dossier
- **Supprimer** — Supprimer définitivement (avec confirmation)

{{< hint warning >}}
**Attention** : La suppression est irréversible. Pensez à exporter vos données avant.
{{< /hint >}}

## Structure d'un dossier

Un dossier contient :

| Composant | Description |
|-----------|-------------|
| **Éléments** | Les nœuds de votre graphe (personnes, lieux, objets...) |
| **Liens** | Les relations entre éléments |
| **Vues** | Configurations de filtres et d'affichage sauvegardées |
| **Fichiers** | Documents, images, PDF joints aux éléments |

---

**Prochaine étape** : [Comprendre l'interface]({{< relref "interface" >}})

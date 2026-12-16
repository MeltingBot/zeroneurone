---
title: "Onglets du canvas"
weight: 4
---

# Onglets du canvas

Organisez un dossier en **espaces de travail thématiques**. Chaque onglet contient un sous-ensemble d'éléments, pour scinder un dossier complexe en vues ciblées (par exemple « Flux financiers », « Personnes d'intérêt », « Lieux »).

---

{{< screenshot "canvas-tabs.webp" "Onglets du canvas : l'onglet « Flux financiers » estompe les éléments qui n'en font pas partie" >}}

## Barre d'onglets

La barre d'onglets apparaît sous la barre d'outils dès qu'au moins un onglet existe. Elle propose toujours la vue **Tous**, qui affiche chaque élément quel que soit son onglet.

| Élément | Description |
|---------|-------------|
| **Tous** | Affiche tous les éléments du dossier |
| **Onglets nommés** | Les onglets créés, chacun avec son sous-ensemble d'éléments |
| **+** | Crée un nouvel onglet |

---

## Gérer les onglets

### Créer un onglet

Cliquez sur **+** dans la barre d'onglets : un onglet est ajouté, son nom prêt à être saisi. Un dossier compte au plus **10** onglets.

### Renommer un onglet

**Double-cliquez** sur le nom de l'onglet dans la barre pour le modifier sur place.

### Supprimer un onglet

Clic droit sur un onglet → **Supprimer l'onglet**.

{{< hint info >}}
**Aucune perte de données** : supprimer un onglet ne retire que le regroupement. Cette action ne supprime jamais d'élément : ils restent dans le dossier et visibles dans **Tous**.
{{< /hint >}}

### Réordonner les onglets

**Glissez** les onglets dans la barre pour changer leur ordre.

---

## Travailler avec les éléments des onglets

Clic droit sur un élément ou sur une sélection, puis sous-menu **Onglets** :

| Action | Effet |
|--------|-------|
| **Nouvel onglet avec la sélection** | Crée un onglet contenant la sélection et l'ouvre. Depuis un onglet, la sélection quitte son onglet d'origine |
| **Déplacer vers l'onglet...** | La sélection rejoint l'onglet choisi et quitte l'onglet ouvert (proposé seulement dans un onglet) |
| **Ajouter à l'onglet...** | La sélection rejoint l'onglet choisi et reste aussi là où elle était |
| **Retirer de l'onglet** | La sélection quitte l'onglet ouvert |

Ces actions s'annulent avec **Ctrl+Z**.

{{< hint info >}}
**Un élément peut n'appartenir à aucun onglet.** Un élément créé dans **Tous**, ou retiré de son dernier onglet, reste dans le dossier et visible dans **Tous**. Il n'est jamais rangé automatiquement dans un onglet.
{{< /hint >}}

### Naviguer entre les onglets

Cliquez sur le nom d'un onglet dans la barre pour l'ouvrir. Cliquez sur **Tous** pour voir tous les éléments.

Chaque onglet retient son **zoom et son cadrage** : en revenant sur un onglet, la vue est celle que vous aviez laissée (enregistrée sur ce poste). Un onglet ouvert pour la première fois se cadre sur ses éléments. **Tous** retient aussi sa vue, le temps de la session. C'est vrai quelle que soit la façon de changer d'onglet (barre, Alt+flèches, recherche, Ctrl+Z, vues enregistrées).

Un dossier s'ouvre sur la vue laissée la dernière fois. Si cette vue ne montre aucun de ses éléments (ajoutés ailleurs depuis, ou zoom sur un coin vide), elle se cadre sur eux.

---

## Éléments fantômes

Les éléments qui appartiennent à un autre onglet mais sont reliés à un élément de l'onglet courant apparaissent comme **éléments fantômes**.

| Aspect | Comportement |
|--------|--------------|
| **Apparence** | Semi-transparent, hachuré, bordure en pointillés |
| **Onglets d'appartenance** | Affichés dans l'onglet **Détail** de l'élément |
| **Navigation** | Clic droit → **Onglets** → **Aller à l'onglet [nom]** pour passer à l'onglet de l'élément |
| **Ramener ici** | Clic droit → **Onglets** → **Déplacer dans cet onglet** : l'élément rejoint l'onglet ouvert et quitte ses autres onglets |

Les éléments fantômes assurent la continuité : les liens entre onglets restent visibles sans changer d'onglet.

---

## Requêtes, filtres et disposition dans un onglet

Dans un onglet, tout porte sur **ses éléments** :

| Fonctionnalité | Comportement dans un onglet |
|----------------|-----------------------------|
| **Requêtes et filtres** | Résultats, compteurs, **Sélectionner** et **Inverser** se limitent aux éléments de l'onglet. La requête est relancée quand on change d'onglet |
| **Arranger** | Seuls les éléments de l'onglet bougent, autour de leur position actuelle. Le résultat est placé sans chevaucher les autres éléments du dossier : la vue **Tous** reste lisible |
| **Analyses** | Clusters, centralité, ponts, isolés, chemins et cycles du panneau Analyses portent sur l'onglet. « Trouver les chemins », depuis le clic droit, cherche dans tout le dossier |
| **Compteurs** | La barre du canvas affiche le nombre d'éléments de l'onglet et de liens entre eux |
| **Extensions** (OneNeurone...) | Reçoivent les éléments de l'onglet |

{{< hint warning >}}
**Éléments partagés** : un élément présent dans plusieurs onglets n'a qu'une position. Arranger un onglet le déplace aussi dans les autres. Le menu **Arranger** l'indique (« Inclut N éléments d'autres onglets »).
{{< /hint >}}

Dans **Tous**, le panneau **Filtres** propose un filtre **Onglets** : cochez un ou plusieurs onglets pour ne garder que leurs éléments, dans toutes les vues (canvas, carte, timeline, matrice).

---

## Interaction avec les autres fonctionnalités

### Recherche

Si un résultat de recherche (**Ctrl+K**) appartient à un autre onglet, la recherche bascule d'abord sur cet onglet, puis centre la vue sur l'élément.

### Vues enregistrées

Une vue retient l'onglet actif. Charger une vue rouvre cet onglet.

### Annuler / Rétablir

Les changements d'appartenance (ajout ou retrait d'éléments dans un onglet) sont suivis : **Ctrl+Z** / **Ctrl+Shift+Z** fonctionnent comme ailleurs.

### Mode focus

Le mode focus (clic droit sur un élément) génère une requête ZNQuery qui ne garde que les membres de l'onglet courant.

---

## Collaboration

| Aspect | Comportement |
|--------|--------------|
| **Structure des onglets** | Synchronisée (noms, membres, ordre) |
| **Onglet actif** | Propre à chaque utilisateur |
| **Cadrage par onglet** | Propre à chaque utilisateur |
| **Mises à jour en temps réel** | Les changements d'onglets apparaissent aussitôt chez tous les utilisateurs connectés |

Chaque collaborateur navigue entre les onglets de son côté. La création, le renommage, la suppression ou le réordonnancement d'un onglet sont visibles par tous.

---

## Import / Export

| Cas | Comportement |
|-----|--------------|
| **Export ZIP / JSON** | Les onglets sont inclus |
| **Import dans un nouveau dossier** | Les onglets sont restaurés |
| **Import dans un dossier existant (fusion)** | Vous choisissez les onglets de l'archive à importer ; ils sont recréés (fusionnés avec un onglet du même nom) ou tout va dans l'onglet actif. Voir [Importer]({{< relref "import-export/import" >}}). |

---

## Conseils

- Utilisez les onglets pour découper un dossier complexe par thème, par hypothèse ou par période.
- Gros dossier : restez sous **environ 12 000 éléments par onglet**. Un onglet ne dessine que ses éléments et leurs voisins directs : la navigation reste fluide même si le dossier entier est bien plus gros.
- La vue **Tous** est toujours disponible et affiche tous les éléments, quel que soit leur onglet.
- Les éléments fantômes montrent les liens entre onglets sans changer de contexte.
- Combinez onglets et vues enregistrées : chaque vue retient son onglet, ses filtres et son cadrage.

---

**Voir aussi** : [Filtres et vues]({{< relref "filters-views" >}}), [Éléments et liens]({{< relref "elements-links" >}})

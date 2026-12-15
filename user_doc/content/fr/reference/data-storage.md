---
title: "Stockage des données"
weight: 2
---

# Stockage des données

Comment ZeroNeurone stocke vos données localement.

## Architecture de stockage

ZeroNeurone utilise trois stockages du navigateur :

| Technologie | Usage | Données |
|-------------|-------|---------|
| **NeuroneDB** (dans OPFS) | Une base par dossier migré, et par DataLake partagé | Éléments, liens, vues, rapports, onglets, requêtes enregistrées, commentaires, DataLake |
| **IndexedDB** | Base de données | Liste des dossiers, réglages, jeux de tags, données des plugins ; contenu des dossiers pas encore migrés |
| **OPFS** | Système de fichiers | Fichiers joints (images, PDF) |

## Nouveau stockage des dossiers

Depuis la version 3, chaque dossier peut avoir sa propre base (NeuroneDB, dans OPFS), chiffrée avec votre clé quand le chiffrement est actif. Le DataLake (données importées en masse) n'existe que dans ce stockage.

### Installation existante

- Au premier lancement, une fenêtre propose de migrer tous les dossiers vers NeuroneDB, après une sauvegarde complète (fichier ZIP).
- **Plus tard** : rien ne change. Vos dossiers restent dans l'ancien stockage, et les nouveaux dossiers y vont aussi. La fenêtre ne revient pas d'elle-même : le bouton **Migration NeuroneDB** de l'accueil la rouvre.
- **Un seul dossier** : menu de sa carte, **Migrer vers NeuroneDB**. Les autres dossiers ne changent pas.
- La fenêtre indique la place nécessaire et la place libre. S'il n'y a pas assez de place, la migration est refusée avant toute copie : le dossier reste dans l'ancien stockage, tel quel. Pendant la migration, un dossier occupe brièvement deux fois sa place (l'ancienne copie et la nouvelle).
- Une icône marque, sur sa carte, un dossier de l'ancien stockage. Il n'a pas de DataLake : l'import en masse propose de le migrer d'abord. Un ZIP qui contient un DataLake pose la même question à l'import ; sans migration, le graphe est importé sans le DataLake.

### Nouvelle installation

Sans aucune donnée dans l'ancien stockage, tout va directement dans le nouveau, sans question.

### Retour à une version antérieure

La migration est définitive : un dossier migré ne revient pas dans l'ancien stockage. Une version 2 de ZeroNeurone ouvre encore son graphe, mais sans ses requêtes enregistrées ni son DataLake, et sa carte sur l'accueil affiche 0 élément. Pour revenir en arrière sans perte, gardez la sauvegarde faite avant la migration.

### Un dossier, un onglet

Un dossier migré ne s'ouvre que dans un onglet à la fois. Ouvert dans un second onglet, il y est refusé avec un message et un bouton **Ouvrir ici** : l'onglet qui le tenait revient à l'accueil, une fois ses dernières modifications enregistrées, et le dossier s'ouvre dans le nouvel onglet. Pendant un import, un export, un calcul long ou une session partagée, il garde le dossier : le nouvel onglet l'indique. Deux dossiers différents s'ouvrent sans problème dans deux onglets.

### Navigation privée

Safari et Firefox refusent OPFS en navigation privée. ZeroNeurone garde alors tous les dossiers dans l'ancien stockage, sans DataLake : l'onglet DataLakes et l'import en masse ne sont pas proposés, et aucune migration n'est demandée. Les fichiers joints, eux aussi dans OPFS, ne peuvent pas être ajoutés. Tout disparaît à la fermeture de la fenêtre : exportez le dossier avant de la fermer.

Ce repli ne vaut que pour un stockage sans base NeuroneDB, ce qui est toujours le cas d'une fenêtre privée. Si OPFS devient indisponible alors que des dossiers ont déjà migré, leur ouverture échoue avec un message : ils ne sont jamais affichés vides.

---

## IndexedDB (Dexie.js)

### Tables

| Table | Contenu |
|-------|---------|
| `dossiers` | Liste des dossiers et leurs paramètres |
| `assets` | Métadonnées des fichiers joints |
| `elements`, `links`, `views`… | Contenu d'un dossier de l'ancien stockage seulement |

La base `zeroneurone-storage` indique dans quelle base NeuroneDB se trouve chaque dossier migré.

### Consultation

Dans les DevTools du navigateur :

1. **F12** → Onglet **Application**
2. **IndexedDB** → **zeroneurone**

Les bases NeuroneDB sont dans le stockage de fichiers de l'origine (OPFS), dossier `neuronedb/`. Leur contenu n'est pas lisible dans les DevTools.

---

## OPFS (Origin Private File System)

### Structure

```
/
├── dossiers/
│   └── {id du dossier}/
│       └── assets/
│           ├── {sha256-hash}.{ext}
│           └── ...
└── neuronedb/
    └── ...          (bases des dossiers et des DataLakes partagés)
```

### Déduplication

Les fichiers sont stockés par leur hash SHA-256 : dans un même dossier, un fichier identique n'est stocké qu'une fois.

---

## Quotas et limites

### Limites navigateur

| Navigateur | Quota approximatif |
|------------|-------------------|
| Chrome | 60% de l'espace disque |
| Firefox | 50% de l'espace disque |
| Safari | 1 Go par défaut |
| Edge | 60% de l'espace disque |

### Vérifier l'utilisation

```javascript
// Dans la console navigateur
navigator.storage.estimate().then(console.log)
```

---

## Persistance

### Storage persistant

ZeroNeurone demande la persistance des données :

```javascript
navigator.storage.persist()
```

Cela empêche le navigateur de supprimer les données en cas de pression mémoire.

### Vérifier le statut

```javascript
navigator.storage.persisted().then(console.log)
```

---

## Sauvegarde

### Export régulier

{{< hint warning >}}
**Important** : Exportez régulièrement vos dossiers en ZIP pour avoir une sauvegarde externe.
{{< /hint >}}

### Risques de perte

Les données peuvent être perdues si :

- Vidage du cache navigateur
- Désinstallation du navigateur
- Mode navigation privée
- Certains nettoyeurs système

---

## Confidentialité

### 100% local

- ✅ Données stockées uniquement sur votre machine
- ✅ Aucun serveur distant
- ✅ Fonctionne hors-ligne
- ✅ Aucune télémétrie

### Partage explicite

Les données ne quittent votre machine que par :

- Export manuel (ZIP, JSON, etc.)
- Copier-coller
- Capture d'écran

---

## Chiffrement at-rest

ZeroNeurone peut chiffrer les données des dossiers avec un mot de passe.

### Activation

Cliquez sur l'icône cadenas (page d'accueil) pour activer, changer ou désactiver le chiffrement.

### Ce qui est chiffré

Quand le chiffrement est actif, sont chiffrés : les bases NeuroneDB des dossiers et des DataLakes partagés, les tables IndexedDB des dossiers de l'ancien stockage, et les fichiers joints dans OPFS. Les données ne sont lisibles qu'après saisie du mot de passe au démarrage.

### Consultation DevTools

Pour un dossier de l'ancien stockage, les champs des enregistrements IndexedDB apparaissent sous la forme `__zn_enc__:...` dans les DevTools — c'est normal.

### Verrouillage de session

Le raccourci `Alt+L` verrouille la session sans fermer le navigateur. Les données redeviennent illisibles jusqu'au prochain déverrouillage.

**Voir aussi** : [Chiffrement at-rest]({{< relref "../features/encryption" >}})

## Dépannage

### Données corrompues

Si l'application ne charge pas :

1. **F12** → **Console** : Vérifier les erreurs
2. **Application** → **Clear site data** : Réinitialiser (⚠️ perd les données)

Si la base d'un seul dossier est illisible, son ouverture propose **Tenter de récupérer le DataLake** (ce qui reste lisible est copié dans une nouvelle base, avec un compte rendu) ou **Repartir d'une base vide** (le graphe revient ; le DataLake, les requêtes enregistrées et les vues sont perdus).

### Espace insuffisant

1. Purger l'historique des dossiers : fenêtre **Stockage** → **Maintenance** (voir [Stockage et maintenance]({{< relref "maintenance" >}}))
2. Supprimer les dossiers inutiles
3. Supprimer les fichiers joints volumineux
4. Exporter en ZIP puis supprimer le dossier

### Migration

Pour changer de navigateur ou machine :

1. Exporter tous les dossiers en ZIP
2. Installer sur le nouveau navigateur
3. Importer les ZIP

---

**Voir aussi** : [Export]({{< relref "../import-export/export" >}})

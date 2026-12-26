# ZeroNeurone

<p align="center">
  <img src="media/zeroneurone.png" alt="ZeroNeurone" width="400">
</p>

**Outil d'amplification cognitive pour analystes et enquêteurs**

Un tableau blanc infini avec des capacités d'analyse de graphe.

*Langue : Français | [English](README.en.md)*

![Version](https://img.shields.io/badge/version-3.0.2-blue)
![License](https://img.shields.io/badge/license-EUPL--1.2-blue)
![React](https://img.shields.io/badge/React-19-61dafb)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6)
![PWA](https://img.shields.io/badge/PWA-ready-5A0FC8)
![i18n](https://img.shields.io/badge/i18n-11%20langues-orange)

Documentation utilisateur : [doc.zeroneurone.com](https://doc.zeroneurone.com)

## Philosophie

- **L'humain reste aux commandes** — aucune action automatique, aucune intelligence artificielle ; les suggestions ne viennent que sur demande.
- **100 % local par défaut** — NeuroneDB et IndexedDB, dans le navigateur ; fonctionne hors ligne, les données ne partent jamais sans action explicite. Deux exceptions, toutes deux déclenchées par l'utilisateur : les tuiles de la carte et la recherche de lieu (OpenStreetMap/Nominatim).
- **Le visuel est l'analyse** — position, couleurs et formes portent le sens que l'utilisateur leur donne.
- **Zéro ontologie imposée** — l'utilisateur crée ses propres concepts ; aucun type d'entité n'est imposé.

> [!WARNING]
> **Sauvegardez vos données.** Tout est stocké dans le navigateur, et nulle part ailleurs. Vider les données du site, réinstaller le navigateur ou perdre son profil efface les dossiers. Il n'existe pas de copie sur un serveur.
>
> - **Sauvegarde complète** : page d'accueil > **Stockage** > **Exporter tout**. L'archive contient chaque dossier complet (éléments, liens, groupes, onglets, commentaires, requêtes, rapport, fichiers joints, clôture et rétention), ainsi que les jeux de tags, les icônes et les modèles d'import. Le DataLake de chaque dossier y est ; un DataLake partagé s'exporte depuis sa propre fenêtre. **Importer** la restaure, en ajoutant aux dossiers existants.
> - **Un dossier** : dans le dossier, **Exporter** > **Sauvegarde** > **ZIP** ; ou **Exporter ZIP** dans le menu de sa carte sur la page d'accueil.
> - **Automatique** : l'extension VaultNeurone envoie des sauvegardes chiffrées vers S3 ou WebDAV.
> - Avec le chiffrement au repos, sans le mot de passe, les données sont perdues : il n'y a pas de récupération.
>
> Les sauvegardes complètes faites avant la version 2.88 ne contiennent ni les onglets, ni les groupes, ni les commentaires, ni les requêtes enregistrées : refaites-en une.

## Fonctionnalités

### Canvas
- Création d'éléments par double-clic, liens par glisser-déposer
- Multi-sélection, copier/coller, alignement, dispositions automatiques (force, hiérarchique, circulaire, grille, dispersion)
- Apparence personnalisable : couleurs, formes, tailles, icônes Lucide ou SVG personnels
- Groupes imbriqués, annotations, minimap, grille magnétique
- **Onglets** : jusqu'à 10 espaces thématiques par dossier (hypothèse, acteur, période) ; les éléments d'autres onglets reliés à l'onglet courant apparaissent en transparence
- Annulation / rétablissement de toutes les opérations, fusion d'éléments comprise

### Données
- **Éléments et liens** avec notes Markdown, tags, propriétés typées, source, dates, géolocalisation (point ou zone)
- **Jeux de tags** : apparence et propriétés associées à un tag, exportés avec le dossier
- **Pièces jointes** : images (HEIC compris), PDF, documents, emails EML et leurs pièces jointes, avec aperçu et extraction de texte et de métadonnées (SHA-256, EXIF, PDF/DOCX/XLSX, en-têtes d'email)
- **Évaluation de l'information**, au choix par dossier :
  - confiance de 0 à 100 % ;
  - grille Europol 4x4 (article 29 du règlement (UE) 2016/794) : fiabilité de la source A/B/C/X et exactitude de l'information 1 à 4 ;
  - code de l'Amirauté / OTAN 6x6.

### DataLake
- **Gros volumes hors du graphe** : import en masse CSV, TSV, JSON, GeoJSON, XLSX, ODS et Parquet ; au-delà de 100 000 lignes, les données vont au DataLake du dossier
- **Exploration** dans le panneau, le canvas, la carte, la chronologie et la matrice ; une ligne ou un lien s'ajoute au graphe à la demande
- **Tags** : vues limitées aux tags cochés, couleur et renommage d'un tag
- **DataLakes partagés** entre dossiers, avec leur page (graphe, carte, table, requêteur)

### Vues
- **Canvas** : graphe principal
- **Carte** : MapLibre GL JS, fonds vectoriels et satellite, bâtiments 3D, navigation temporelle
- **Timeline** : frise chronologique virtualisée (plus de 10 000 éléments)
- **Matrice** : vue tableau triable, filtrable et éditable, export CSV

### Recherche, filtres et requêtes
- Recherche plein texte (`Ctrl+K`) et rechercher-remplacer, en texte simple ou en expression régulière
- Filtres par tags, propriétés, confiance ou cotation, dates ; vues sauvegardées
- **ZNQuery** : langage de requêtes structuré (`tag = "personne" AND confidence > 50`), avec constructeur visuel et requêtes sauvegardées, servi par les index NeuroneDB

### Analyse de graphe
- Communautés (Louvain), centralité (degré, intermédiarité), ponts entre clusters
- Plus court chemin, mode focus sur le voisinage à N niveaux, nœuds isolés
- Similarité des libellés pour repérer les doublons
- Suggestions de liens à la demande : valeurs et sources communes, inclusion dans une zone, lieux proches, rencontres (même endroit, même moment) ; l'analyste accepte ou écarte, le lien garde la preuve

### Rapport et synthèse
- Rapport rédigé en Markdown avec références cliquables vers les éléments
- Synthèse générée à partir du graphe (HTML, Markdown, JSON)
- Export HTML interactif (rapport + graphe navigable) et impression via le navigateur

### Import et export
- **Natif** : ZIP (données + pièces jointes, chiffrement optionnel) et JSON ([format documenté](docs/json-import-format-fr.md))
- **Graphes** : CSV, GraphML, GEXF, GML, DOT (Graphviz), Gephi Lite, Excalidraw, Mermaid (import, et copie d'une sélection en Mermaid ou en DOT)
- **i2 Analyst's Notebook** : import ANX et ANB, export ANX
- **Obsidian** : export en coffre (fiches Markdown, relations en wikilinks, canvas par onglet)
- **Renseignement et OSINT** : STIX 2.1, OSINT Industries, Graph Palette, PredicaGraph, OSINTracker
- **Spécialisés** : GEDCOM 5.5.1/7.0 et GeneWeb (généalogie), FEC (fichier des écritures comptables, en graphe de flux financiers)
- **JSON quelconque** par un assistant de mapping, avec modèles réutilisables ; aussi par simple collage sur le canvas
- **Images** : PNG haute résolution, SVG ; **géographie** : GeoJSON
- Import dans le dossier ouvert, avec placement visuel

### Collaboration
- Synchronisation temps réel (Yjs) chiffrée de bout en bout (AES-256-GCM)
- Partage par lien : la clé reste dans le fragment de l'URL et n'est jamais envoyée au serveur
- Mode asynchrone : les modifications sont conservées 7 jours pour les collaborateurs absents
- Curseurs, sélections et présence des participants ; synchronisation des pièces jointes et des onglets
- Identifiant de salle haché : le serveur ne peut pas corréler les sessions

### Sécurité et conservation
- **Chiffrement au repos** optionnel de toutes les données locales : AES-256-GCM pour les bases NeuroneDB et les fichiers, XSalsa20-Poly1305 pour les enregistrements IndexedDB, PBKDF2-SHA256 600 000 itérations. Verrouillage de session avec `Alt+L`. Mot de passe irrécupérable, sans porte dérobée. [Documentation technique](docs/encryption-fr.md)
- **Rétention** : durée de vie par dossier, avec avertissement, lecture seule, suppression proposée ou caviardage à l'expiration

### Extensions
Système de plugins par emplacements (menus, panneaux, en-tête, raccourcis, rapport, import/export). Sans plugin, aucun impact sur l'application. [Guide du développeur](docs/plugin-development-fr.md)

### Application
- PWA installable, fonctionne entièrement hors ligne
- 11 langues : français, anglais, espagnol, allemand, italien, portugais, néerlandais, polonais, ukrainien, basque, catalan
- Tutoriel guidé et dossier d'exemple
- Accessibilité partielle : toutes les modales gèrent le focus, les boutons ont un nom accessible, la matrice est annoncée comme un tableau. Le graphe lui-même (canvas, carte, timeline) n'est pas encore navigable au clavier ; la conformité WCAG AA n'est pas atteinte.

## Stack technique

| Couche | Technologie |
|--------|-------------|
| Framework | React 19 + TypeScript + Vite |
| État | Zustand |
| Stockage | NeuroneDB (OPFS), Dexie.js (IndexedDB) |
| Canvas | React Flow |
| Carte | MapLibre GL JS |
| Analyse | Graphology |
| Recherche | MiniSearch (plein texte), index NeuroneDB (ZNQuery) |
| Synchronisation | Yjs + y-websocket |
| Cryptographie | Web Crypto API (AES-256-GCM), tweetnacl (XSalsa20-Poly1305) |
| Style | Tailwind CSS |
| Tests | Vitest, Playwright |

## Installation

Prérequis : Node 22.13 ou plus.

```bash
git clone https://github.com/MeltingBot/zeroneurone.git
cd zeroneurone
npm install
npm run dev
```

L'application est accessible sur `http://localhost:5173`.

Pour un déploiement, `docker-compose.yml` fournit l'application et le serveur relais derrière Traefik.

Pour un hébergement Apache classique, y compris dans un sous-répertoire (`VITE_BASE=/Zeroneurone/ npm run build`), voir [docs/deploiement-apache-fr.md](docs/deploiement-apache-fr.md).

## Utilisation

### Raccourcis clavier

| Action | Raccourci |
|--------|-----------|
| Recherche | `Ctrl+K` |
| Copier / Couper / Coller | `Ctrl+C` / `Ctrl+X` / `Ctrl+V` |
| Dupliquer | `Ctrl+D` |
| Annuler / Rétablir | `Ctrl+Z` / `Ctrl+Shift+Z` |
| Supprimer la sélection | `Suppr` / `Retour arrière` |
| Sélectionner tous les liens | `Ctrl+Shift+A` |
| Nouvel élément / groupe / annotation | `E` / `G` / `N` |
| Vue Canvas / Carte / Timeline / Matrice | `1` / `2` / `3` / `4` |
| Verrouiller la session (chiffrement) | `Alt+L` |

### Canvas

| Action | Résultat |
|--------|----------|
| Double-clic sur le canvas | Créer un élément |
| Glisser d'un élément à un autre | Créer un lien |
| Glisser d'un élément vers le vide | Créer un élément lié |
| Clic droit | Menu contextuel |
| Molette | Zoom |

### Collaboration

1. Ouvrir un dossier et cliquer sur **Partager**
2. Renseigner l'URL du serveur de synchronisation (une seule fois)
3. Activer le mode asynchrone si les collaborateurs travaillent à des moments différents
4. Transmettre le lien de partage ; les collaborateurs l'ouvrent pour rejoindre

> En mode asynchrone, conservez le lien de partage : c'est le seul moyen de rejoindre la session et de déchiffrer les données.

Le serveur relais fourni (`relay/index.js`) gère le temps réel et le mode asynchrone :

```bash
npm run relay-server   # ws://localhost:4444
```

## Architecture

### Stockage
- **Dossiers** (éléments, liens, vues, rapport, onglets, requêtes, commentaires) et **DataLake** : une base NeuroneDB par dossier, dans OPFS ([`packages/neuronedb/`](packages/neuronedb/))
- **Réglages et index** (liste des dossiers, jeux de tags, icônes, modèles d'import, métadonnées des fichiers) : IndexedDB via Dexie. Sans OPFS (navigation privée de certains navigateurs), les dossiers restent dans IndexedDB
- **Fichiers** : OPFS, dédupliqués par SHA-256
- **Synchronisation** : Y.Doc avec persistance IndexedDB locale
- **Index de recherche** : MiniSearch, reconstruit au chargement

### Sécurité de la collaboration

```
┌─────────────┐          ┌─────────────────┐          ┌─────────────┐
│  Client A   │◄────────►│  Serveur relais │◄────────►│  Client B   │
│ Clé : xxxxx │ chiffré  │  (ne voit que   │ chiffré  │ Clé : xxxxx │
└─────────────┘          │  du chiffré)    │          └─────────────┘
                         └─────────────────┘
```

- Clé générée côté client, transmise uniquement dans le fragment de l'URL (`#key=...`)
- Le serveur ne relaie que des données chiffrées

## Développement

```bash
npm run dev                          # serveur de développement
npx tsc --noEmit -p tsconfig.app.json  # vérification TypeScript
npm run test:unit                    # tests unitaires (Vitest)
npm run test:e2e                     # tests end-to-end (Playwright)
npm run lint                         # ESLint
npm run build                        # build de production
```

Le format des données est décrit dans [docs/json-import-format-fr.md](docs/json-import-format-fr.md).

## Contribuer

Les contributions sont les bienvenues : ouvrez une issue ou une pull request.

## Licence

[EUPL-1.2](LICENSE) - Yann PILPRÉ 2026. Les versions 2.x et antérieures restent sous licence MIT.

---
title: "Import, export et plugins"
weight: 4
---

# Import, export et plugins

Faire entrer et sortir vos données, et étendre ZeroNeurone.

---

## Import / Export

### Quel format pour sauvegarder ?

**ZIP**. Il embarque tout : métadonnées ET fichiers joints. Les autres formats (JSON, CSV) c'est pour l'interopérabilité, pas pour la sauvegarde.

### J'ai un Excel, ça marche ?

Oui. Importez directement votre `.xlsx` (ou le `.ods` de LibreOffice). Si les colonnes sont celles de ZeroNeurone, tout arrive tel quel ; sinon un assistant vous laisse relier chaque colonne à un champ. Seul le vieux `.xls` (Excel 97-2003) doit d'abord repasser en `.xlsx`. Détails dans [Import]({{< relref "/import-export/import#tableur-xlsx-ods" >}}).

### Et avec mes autres outils ?

Il y a de bonnes chances que ça passe :

| Outil | Comment |
|-------|---------|
| Gephi | Export **GraphML** ou **GEXF**, retour par GEXF ou Gephi Lite |
| i2 Analyst's Notebook | Import **ANX** et **ANB**, export **ANX** : aller-retour compris |
| QGIS | Export **GeoJSON** : points et lignes avec toutes leurs propriétés |
| Obsidian | Un coffre avec une fiche par élément |
| Mermaid | Un diagramme à coller dans votre wiki |
| STIX | Bundles STIX 2.1, pour les amateurs de cyber threat intelligence |

Et aussi Excalidraw, OSINT Industries, GEDCOM, FEC comptable... La liste complète est dans [Import]({{< relref "/import-export/import" >}}) et [Export]({{< relref "/import-export/export" >}}). Elle est longue.

### Le rapport HTML, ça fait quoi exactement ?

Un **fichier HTML autonome** avec votre rapport et un graphe SVG interactif. Pas besoin de ZeroNeurone pour le consulter. Au menu :

- Recherche (Ctrl+K) avec navigation clavier
- Filtrage par tags via un popover
- Images embarquées dans les formes du graphe
- Layout réversible (rapport à gauche ou à droite)
- Colonnes redimensionnables entre rapport et graphe
- Table des matières, thème clair/sombre, export Markdown

Le tout dans un seul fichier. Envoyez-le par email, et c'est immédiatement lisible.

### L'export ZIP peut être chiffré ?

Oui. Quand le chiffrement au repos est activé, l'export ZIP peut être protégé par mot de passe (format `.znzip`). Le destinataire devra connaître le mot de passe pour l'ouvrir.

---

## Plugins

### ZeroNeurone a des plugins ?

Oui. Un système d'extensions par slots. Les plugins peuvent ajouter des onglets, des entrées de menu contextuel, des raccourcis clavier, des hooks d'export/import, et plus encore. Zéro impact quand aucun plugin n'est installé.

Côté sécurité : une erreur de plugin ne plante jamais l'application, mais un plugin a accès à vos données de dossier. N'installez que des plugins de confiance.

### Comment j'installe un plugin ?

Déposez le fichier `.js` et son `manifest.json` dans le dossier `dist/plugins/`. Pour Docker, copiez-les dans `plugins/` avant le build. Pas de marketplace, pas de store — c'est un fichier, on le pose, ça marche.

### On m'a parlé de OneNeurone ?

C'est le plugin IA de ZeroNeurone. **OneNeurone** ajoute un assistant intelligent à votre dossier : dialogue avec le graphe en contexte, extraction d'entités et relations (NER), génération de rapports selon 5 registres (judiciaire, renseignement, corporate, journalistique, CERT), détection de patterns et anomalies, et analyse croisée inter-dossiers.

Philosophie : **"Le Neurone propose, l'analyste dispose."** Il ne modifie jamais le graphe directement, aucune donnée n'est envoyée sans votre action explicite, et il fonctionne 100% hors-ligne avec Ollama ou LM Studio. Multi-provider : Ollama, LM Studio, Anthropic, OpenAI, Mistral, directement dans le navigateur (WebLLM), ou endpoint custom.

Si vous le retirez, ZeroNeurone fonctionne à l'identique. C'est un plugin, pas une dépendance.

Et il est open-source, sous licence EUPL-1.2, comme ZeroNeurone : le code est sur [GitHub](https://github.com/MeltingBot/oneneurone).

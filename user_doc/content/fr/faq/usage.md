---
title: "Utilisation et vues"
weight: 2
---

# Utilisation et vues

Le quotidien dans un dossier : créer, organiser, analyser, s'y retrouver.

---

## Premiers pas

### Je débute, par où je commence ?

Par le **tutoriel guidé** : bouton dans le bandeau d'accueil, ou l'icône **chapeau de diplômé**. Des bulles vous montrent où cliquer, et chaque étape se valide quand vous l'avez vraiment faite. Pas de « Suivant » à marteler. Le tout se passe dans un dossier d'entraînement, à jeter à la fin sans remords.

### J'ai trop de dossiers pour des cartes

Les deux boutons à droite de la recherche passent de la grille à une liste dense, une ligne par dossier, même menu **⋯**. Les favoris (l'étoile) restent groupés en tête. Le choix est gardé sur cet appareil.

### Créer, relier, supprimer ?

- **Créer** : double-clic sur le canvas. Boom, un élément. Ou **E**, pour les allergiques à la souris.
- **Relier** : glissez d'un élément vers un autre. Le lien se crée tout seul.
- **Supprimer** : sélectionnez, puis **Suppr** ou **Retour arrière**. Classique.

### J'ai fait une bêtise, je peux annuler ?

**Ctrl+Z** annule. **Ctrl+Shift+Z** rétablit. Ça couvre tout : créations, suppressions, modifications de propriétés, groupes, filtres, sections de rapport.

### Comment je groupe des éléments ?

1. Sélectionnez-en plusieurs (Ctrl+clic ou dessinez un rectangle)
2. Clic-droit → **Grouper**

Ils bougent ensemble maintenant. C'est beau.

### Je peux fusionner deux éléments ?

Oui. Sélectionnez 2 éléments → clic-droit → **Fusionner**. Choisissez le label à garder, le reste (propriétés, tags, fichiers, liens) est fusionné intelligemment. Les liens en double sont combinés, les auto-liens supprimés.

---

## Organiser et analyser

### Où sont les types d'entités ? Personne, entreprise, téléphone...

Il n'y en a pas. Exprès. ZeroNeurone n'impose aucune ontologie : un élément est ce que vous en dites. Une **personne**, c'est un élément avec le tag `personne`. Un **lieu**, pareil. Un concept que personne n'a encore inventé ? Pareil aussi.

Les **tags** font tout le travail : ils filtrent, colorent, servent dans les requêtes. Et pour ne pas tout ressaisir à chaque fois, les **jeux de tags** associent à un tag une couleur, une forme, une icône et des propriétés suggérées (date de naissance, SIREN, IBAN...). Quelques jeux sont fournis d'office, tout se modifie, rien n'est sacré. Détails dans [Tags et propriétés]({{< relref "/features/tags-properties" >}}).

### Je peux coter mes infos façon Europol ?

Oui. Panneau du dossier → **Évaluation de l'information** → choisissez **Europol (4x4)** ou **Amirauté / OTAN (6x6)**. Chaque élément et lien se cote alors avec deux codes (ex. **B2** : source le plus souvent fiable, information connue de la source). Le choix vaut pour tout le dossier, collaborateurs compris. Revenir au modèle ZeroNeurone ne perd rien : rien n'est converti, tout est conservé. Détails dans [Évaluation de l'information]({{< relref "/features/evaluation" >}}).

### C'est quoi les onglets canvas ?

Des **espaces de travail thématiques** au sein d'un même dossier. Un onglet par hypothèse, par acteur, par période... Les éléments d'autres onglets connectés au vôtre apparaissent en transparence. Pratique pour ne pas tout mélanger.

### Je mets des coordonnées GPS comment ?

1. Sélectionnez l'élément
2. Panneau de détail → **Localisation**
3. Tapez les coordonnées, collez une paire `latitude, longitude` copiée ailleurs, ou **Choisir sur la carte**

Plus direct : en vue carte, clic droit à l'endroit voulu → **Nouvel élément**. Il naît déjà localisé.

### Ma carte est toute plate, elle est où la 3D ?

Coupée par défaut. Panneau **Vues** → **Relief** : le globe pour le terrain et l'inclinaison, l'immeuble pour les bâtiments en volume (à partir du zoom 14). Clic droit + glisser pour pencher la carte.

### C'est quoi ce « +2 » sous mon marqueur ?

Deux éléments reliés à celui-ci, qui n'ont pas de position : un compte, un document, un pseudo... Cliquez la pastille, ils se déploient autour en pointillés. Recliquez, ils rentrent.

### Je veux un périmètre de 5 km autour d'un lieu

**Zone** → **Cercle** dans la barre de la carte, un clic au centre, la souris jusqu'à « r = 5 km », un second clic. La zone devient un élément comme un autre, avec sa surface et son rayon en propriétés. Voir [Zones géographiques]({{< relref "/features/map-view#zones-géographiques" >}}).

### Je peux rédiger mon rapport dedans ?

Oui. Onglet **Rapport** du panneau latéral : des sections en Markdown, et `[[` pour citer un élément. La référence devient un lien cliquable vers le graphe — fini les « cf. annexe 3, page 12 ». Vous partez d'une page blanche ? La **Synthèse** (barre d'outils) génère un premier jet structuré, pour le dossier entier, un onglet ou votre sélection, en HTML, DOCX, Markdown ou JSON+, ou directement à l'impression (PDF). Détails dans [Synthèse]({{< relref "/features/synthesis" >}}).

### Les filtres ne suffisent plus, je fais comment ?

**ZNQuery**, le langage de requêtes maison. Onglet **Requête** du panneau latéral, ou `?` dans la recherche (Ctrl+K). Du clic pour les timides, du texte pour les autres :

```
tag = "personne" AND confidence > 70
WITHIN 2 HOPS OF tag = "suspect"
```

La deuxième ramène tout ce qui est à deux liens d'un suspect. Les requêtes se sauvegardent. Le mode d'emploi est dans [Requêtes avancées]({{< relref "/features/queries" >}}).

### Et les EXIF de mes photos ? Les métadonnées des fichiers ?

ZeroNeurone les lit pour vous. Joignez une photo, un PDF, un document Office ou un e-mail : il fouille dedans et vous montre ce qu'il a trouvé. Appareil, date de prise de vue, auteur, dates de modification, expéditeur, IP d'origine d'un mail, pixels de tracking... Vous cochez ce qui vous intéresse, ça devient des propriétés de l'élément.

Une photo avec des **coordonnées GPS** ? L'élément atterrit directement sur la carte. Vous aviez cliqué « Ignorer » un peu vite ? L'icône **information** sur la ligne du fichier relance l'analyse. Et tout se passe dans votre navigateur : vos fichiers ne partent nulle part pour être analysés. Détails dans [Fichiers joints]({{< relref "/features/attachments" >}}).

### Je peux joindre un fichier à un lien ?

Oui. Sélectionnez le lien : son panneau de détail a une section **Fichiers**, comme un élément. Idéal pour la pièce qui prouve la relation elle-même : l'acte de vente, l'ordre de virement, le relevé d'appels. Un trombone et le nombre de fichiers s'affichent sous le libellé du lien, et la recherche retrouve le lien grâce au texte du fichier. Détails dans [Fichiers joints]({{< relref "/features/attachments#fichiers-sur-un-lien" >}}).

### Je peux chercher dans un PDF joint ?

Oui. Aperçu (icône œil) → **Ctrl+F**. Ça surligne, ça ignore les accents, **Entrée** pour le suivant. Un PDF scanné sans texte, en revanche, n'aura pas de texte à rechercher.

### Je peux déplacer le panneau latéral ?

Oui. Bouton de position dans l'en-tête du panneau — menu droite, bas, gauche ou fenêtre détachée. Le choix est mémorisé (sauf le mode détaché). L'ordre de ses onglets aussi se change : glissez une icône sur une autre.

---

## Vues et gros graphes

### C'est quoi la vue Matrice ?

Un **tableur** de vos éléments, ou de vos liens. Touche **4**. Tri, filtre par colonne, modification au double-clic, copie, export CSV, XLSX ou ODS. Comme Excel, mais branché sur le dossier : ce que vous corrigez dans une cellule est corrigé partout. Détails dans [Vue matrice]({{< relref "/features/matrix-view" >}}).

### J'ai filtré la matrice, mais la carte affiche toujours tout

Normal, les filtres de colonnes restent dans la matrice. Bouton **Toutes les vues** : ils deviennent une requête, et le canvas, la carte et la timeline suivent.

### J'ai tapé une date dans la matrice et rien n'a changé

La cellule n'a pas compris. Les dates s'écrivent `2024-03-15`, ou `2024-03-15 14:30` avec l'heure. Ce qui ne se lit pas comme une date est ignoré plutôt que de transformer votre date en texte.

### Et la Timeline ?

Touche **3**. Tout ce qui est daté, rangé dans le temps : événements, relations, propriétés de date. La **barre de densité** montre les périodes chargées (un clic filtre dessus), les **couloirs** répondent à « qui fait quoi, quand », et l'**histogramme d'activité** trahit les habitudes : appels du matin, connexions du dimanche. Détails dans [Timeline]({{< relref "/features/timeline" >}}).

### Mon événement s'étire jusqu'à aujourd'hui, c'est normal ?

Oui : pas de date de fin, donc fait en cours. Une location sans fin de bail, un compte jamais clos... Donnez-lui une fin dans sa fiche et la barre s'arrête. Pour un fait ponctuel, mettez la même date au début et à la fin.

### Je ne vois pas mes relations dans les couloirs

Masquées par défaut en mode couloirs, pour ne pas tout noyer. Bouton **Liens** dans la barre de la timeline.

### Il trouve des choses tout seul ?

Seulement quand vous lui demandez.

- Le panneau **Insights** passe le graphe à la moulinette : **clusters** (qui traîne avec qui), **centralité** (qui est au milieu de tout), **ponts** (ceux qui relient deux mondes), éléments isolés, cycles. Sélectionnez deux éléments et il trouve le **plus court chemin** entre eux. Détails dans [Analyse de graphe]({{< relref "/features/graph-analysis" >}}).
- L'onglet **Suggestions** (icône ampoule) → **Analyser le dossier** repère les liens que vos données laissent supposer : deux personnes avec le même numéro de téléphone, deux suspects au même endroit au même moment... Rien n'est créé sans votre accord. L'analyse ne tourne jamais en arrière-plan, et ne porte que sur les éléments affichés (filtres et onglet compris). Détails dans [Suggestions de liens]({{< relref "/features/link-suggestions" >}}).

Il montre, vous concluez.

### Mon graphe ressemble à un plat de spaghettis

Classique passé 200 éléments. Trois remèdes :

- les **filtres**, pour n'afficher que ce qui compte (tags, confiance, propriétés...) ;
- le mode **Focus** (touche **F**), pour isoler un élément et son voisinage ;
- les **vues**, pour sauvegarder une configuration et y revenir d'un clic.

Détails dans [Filtres et vues]({{< relref "/features/filters-views" >}}).

### Je ne retrouve plus un élément

**Ctrl+K**. La recherche fouille les labels, notes, tags, propriétés... et même le texte des PDF et documents joints. Elle pardonne les fautes de frappe : « dupond » trouve « Dupont ».

### Et les gros dossiers ?

ZeroNeurone est mesuré et testé, collaboration comprise, sur des dossiers de **10 000 éléments et 15 000 liens**. Créer, supprimer, annuler et changer d'onglet restent rapides. Tout dézoomé sur plus de 1 500 éléments à l'écran, le graphe entier (éléments et liens) est dessiné d'un seul bloc : déplacement et zoom restent fluides, et tous les liens sont visibles. On y sélectionne (clic, Maj+cadre), on y ouvre le menu contextuel et on y déplace un élément ou la sélection en le saisissant exactement (à côté, le glisser déplace la vue). Un lien se sélectionne d'un clic, sauf là où plusieurs traits se croisent : le clic désélectionne alors tout, zoomez pour viser. Pour relier des éléments, zoomez. En zoom rapproché, au-delà de 500 éléments, les liens sont masqués pendant le pan/zoom.

**Limite opérationnelle : environ 12 000 éléments sur un même onglet.** Au-delà, le dossier s'ouvre et s'affiche, mais la navigation perd en fluidité.

Pour un dossier plus volumineux, **segmentez-le en onglets** (par thème, par source, par période) : un onglet ne dessine que ses éléments et leurs voisins directs, la navigation reste rapide quel que soit le volume total du dossier. Voir [Onglets du canvas]({{< relref "/features/canvas-tabs" >}}).

Ce qui pèse aussi, ce sont les **propriétés** : le graphe d'un dossier ouvert est chargé entier en mémoire. Les données en masse (des centaines de milliers de lignes et plus) vont dans le DataLake du dossier, lu par requêtes et jamais chargé en entier. Les mesures (import, ouverture, recherche, matrice) selon le nombre d'éléments et de propriétés sont dans [Limites et performances]({{< relref "/reference/performance" >}}).

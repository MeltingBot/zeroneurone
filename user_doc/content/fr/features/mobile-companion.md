---
title: "Compagnon mobile"
weight: 9
---

# Compagnon mobile

Ouvrez un dossier partagé sur un téléphone, depuis le navigateur, sans installation : capturer sur le terrain (photo, note, position), consulter les éléments, la carte et la chronologie, modifier notes, tags et propriétés, commenter.

Le compagnon passe par la [collaboration]({{< relref "collaboration" >}}) : le dossier doit être partagé **en mode asynchrone**.

Cinq onglets en bas de l'écran : **Éléments**, **Carte**, **Chronologie**, **Commentaires** et **Nouveau** (la capture).

{{< screenshot "companion-list.webp" "Le compagnon : la liste des éléments du dossier" "280" >}}

---

## Ouvrir un dossier sur le téléphone

1. Sur le poste, partagez le dossier en cochant **Collaboration asynchrone**
2. Dans la fenêtre de partage, cliquez **Ouvrir sur mobile** : un QR code s'affiche
3. Scannez-le avec l'appareil photo du téléphone
4. Indiquez votre nom (il apparaît aux autres participants), puis **Ouvrir sur ce téléphone**

{{< screenshot "companion-qr.webp" "Fenêtre de partage sur le poste : le QR code (flouté ici) ouvre le compagnon" "300" >}}

{{< screenshot "companion-join.webp" "Première ouverture sur le téléphone : nom et code d'écriture" "280" >}}

Le dossier est ensuite listé à l'adresse `/m/` : plus besoin du QR code pour le rouvrir.

Sur le poste, le téléphone apparaît dans les avatars de présence, marqué d'une icône téléphone.

Le QR code donne le même accès que le poste qui l'affiche, sans code à saisir. Un lien de partage reçu, ouvert ou collé sur le téléphone, demande le **code d'écriture** ; laissé vide, le dossier s'affiche marqué **Lecture seule**, reçoit les modifications, et ne propose ni capture, ni modification, ni commentaire. Voir [Lecture seule]({{< relref "collaboration#lecture-seule" >}}).

Un lien de partage desktop (`/join/…`) ouvert sur un téléphone mène aussi au compagnon. Sur cette page, vous pouvez aussi **coller le lien de partage** (le lien desktop `/join/…` convient) ou le **scanner** avec le lecteur intégré (Android et iPhone) : sans dossier sur le téléphone, touchez le grand QR code de l'accueil.

{{< hint warning >}}
**Le QR code donne accès au dossier.** Il contient la clé de chiffrement, comme le lien de partage : ne l'affichez pas devant des tiers et ne le photographiez pas ailleurs que sur le téléphone concerné. Arrêter le partage invalide tous les liens et QR codes.
{{< /hint >}}

### Pourquoi le mode asynchrone

Le serveur relais ne conserve pas le dossier : il transmet les modifications entre participants connectés. En mode asynchrone, il garde aussi les modifications **48 heures** (réglage par défaut du relais) pour qui se connecte plus tard. Chaque appareil reçoit, à sa connexion, ce qu'il n'a pas encore reçu, même s'il est seul en ligne : une capture faite pendant que le poste est éteint lui parvient quand il se reconnecte. Sans ce mode, elle ne lui parviendrait que lorsque les deux sont en ligne en même temps.

{{< hint info >}}
Relais auto-hébergé : cette remise à un appareil seul demande le relais de la version 2.93.1 ou plus récente.
{{< /hint >}}

À la première ouverture sur le téléphone, un poste ayant le dossier ouvert doit être en ligne : c'est lui qui envoie le contenu.

---

## Nouvel élément

Onglet **Nouveau** : seul un titre ou une note suffit ; photos, fichiers et position sont facultatifs. Les actions sont des icônes ; un appui long ou un lecteur d'écran en donne le nom.

{{< screenshot "companion-new.webp" "Formulaire Nouveau : titre, note, source, et position du téléphone" "280" >}}

| Champ | Usage |
|-------|-------|
| **Titre** | Libellé de l'élément créé (à défaut : « Capture du » + date et heure) |
| **Source** | Source de l'information |
| **Note** | Texte libre, recherché comme les notes du poste |
| Appareil photo | Ouvre l'appareil photo ; la photo devient une pièce jointe de l'élément |
| Trombone | Photos, vidéos, sons ou documents du téléphone (plusieurs à la fois), mêmes types que sur le poste |
| Repère | Position GPS du téléphone (autorisation demandée par le navigateur) ; l'élément apparaît sur la carte |
| Repère sur carte | Position choisie en touchant la carte (le repère se déplace en le faisant glisser) |

L'élément reçoit la **date de collecte** (l'instant de la capture). Il arrive sur le poste **sous les éléments existants**, aligné à gauche : les captures successives forment une colonne. Si un onglet est affiché, il y est rangé. Aucun tag n'est ajouté automatiquement. La fiche de l'élément s'ouvre ensuite : tags et propriétés s'y ajoutent.

Les images sont réduites à 2048 pixels de côté avant l'envoi (une photo HEIC d'iPhone devient un JPEG) : elles restent dans la copie du dossier de chaque participant. Les autres fichiers partent tels quels, 50 Mo au plus chacun.

### Partager depuis une autre application (Android)

Une fois le compagnon installé sur l'écran d'accueil, **ZeroNeurone** apparaît dans le menu **Partager** d'Android (galerie, navigateur, messagerie…). Le partage ouvre le formulaire **Nouveau** rempli avec le titre, le texte, le lien (en source) et les fichiers ; vous choisissez le dossier s'il y en a plusieurs, puis **Ajouter au dossier**. Un partage abandonné est effacé au retour, ou au plus tard un jour après. iPhone : Safari ne permet pas à une page web de recevoir un partage.

ZeroNeurone n'apparaît dans le menu **Partager** que si le compagnon a été installé depuis une de ses pages (`/m/`), pas depuis la version poste. Sur un compagnon installé avant cette fonction, Android ne s'en aperçoit qu'à une de ses mises à jour périodiques ; s'il n'apparaît pas, désinstallez le compagnon puis réinstallez-le depuis `/m/`.

### Hors réseau

Sans réseau, la capture est enregistrée sur le téléphone et l'en-tête affiche **N en attente**. Elle part à la reconnexion ; le compteur revient alors à zéro. **Gardez la page ouverte jusqu'à ce que le compteur soit à zéro.**

---

## Consulter

| Onglet | Contenu |
|--------|---------|
| **Éléments** | Liste et recherche. Les icônes au-dessus de la liste la trient : plus récents, nom, ou nombre de liens (affiché sur chaque ligne). Une étiquette au nom d'un collaborateur signale l'élément sur lequel il travaille (pleine s'il le modifie) ; une ligne modifiée depuis un autre appareil s'éclaire brièvement |
| **Carte** | Éléments localisés, regroupés quand ils sont proches, et liens entre eux ; toucher un lien affiche ses extrémités ; bouton de position ; fond satellite |
| **Chronologie** | Périodes et événements des éléments, liens datés, groupés par jour (la date de collecte n'y figure pas, comme sur le poste). En haut, une frise des années (ou des mois) avec le nombre d'entrées de chacune : la toucher saute à la période. Les boutons à droite inversent l'ordre (plus récent d'abord) et sautent à une date. Toucher un événement ouvre la fiche sur cet événement |
| **Commentaires** | Commentaires ouverts du dossier (résolus sur demande) ; résoudre, rouvrir, supprimer (après confirmation) |

{{< screenshot "companion-map.webp" "Carte : éléments localisés et liens entre eux" "280" >}}

{{< screenshot "companion-timeline.webp" "Chronologie : événements groupés par jour, frise des mois en haut" "280" >}}

### Onglets et tags

Sous la recherche, les onglets du canvas : en toucher un n'affiche que ses éléments (liste, carte, chronologie, recherche). Le bouton de réglage à droite crée, renomme et supprime les onglets ; la suppression laisse les éléments dans le dossier.

Toucher un tag dans une fiche filtre sur ce tag ; taper `#` dans la recherche propose les tags du dossier. Plusieurs tags se cumulent ; la croix en retire une.

### Recherche

La barre de recherche reste en haut de tous les écrans. La recherche est celle du poste : tolérance aux fautes de frappe, début de mot, et recherche dans les libellés, notes, tags, propriétés, événements, commentaires, texte des pièces jointes et liens. Un élément trouvé par un de ses événements s'ouvre sur cet événement. Sous chaque résultat, un extrait montre où le mot a été trouvé.

### Fiche d'un élément

Tags, note, photos (toucher pour agrandir), informations, liens, commentaires.

{{< screenshot "companion-element.webp" "Fiche d'un élément : tags, note, informations et onglets" "280" >}}

- **Pièces jointes** : la miniature est toujours là. Un fichier ajouté depuis un poste est demandé à un poste en ligne quand vous le touchez (une barre montre la réception), puis gardé sur le téléphone. Sans poste en ligne : **Disponible quand un poste est en ligne**

- **Libellé** : le crayon à côté du nom, en haut, le modifie
- **Position** : l'icône de repère à côté de **Informations** place l'élément en touchant la carte ; le crayon de la ligne Position la déplace ou la retire. Les éléments déjà localisés du dossier apparaissent en points gris pour se repérer
- **Note** : affichée mise en forme (Markdown) ; le crayon ouvre l'édition, la coche l'envoie, la croix annule
- **Tags** : toucher un tag affiche les éléments qui le portent ; le bouton en pointillés (crayon ou +) permet d'ajouter ou retirer les tags déjà utilisés dans le dossier
- **Propriétés** : toucher une valeur pour la modifier, avec la saisie adaptée à son type (texte, nombre, date, oui/non, pays dans une liste), ou la supprimer (corbeille, à toucher deux fois) ; une position ne peut qu'être supprimée
- **+** à droite d'**Informations** : choisir un nom déjà utilisé dans le dossier (son type est repris) ou en saisir un nouveau, puis le type (texte, nombre ou date) et la valeur
- **Événements** : listés par date ; le **+** en ajoute un (libellé, date et heure, pré-remplies à maintenant, description, source, position du téléphone ou choisie sur la carte), le crayon d'un événement le modifie ou le supprime. Ils alimentent la chronologie, et la carte s'ils ont une position. Une date d'événement laissée telle quelle garde sa précision (année, mois)
- **Onglets** : toucher un onglet range l'élément dedans ou l'en retire
- **Cotation** : le code (`B2`, `70%`) s'affiche à côté de l'élément, de chaque propriété, de chaque événement et de chaque lien. L'icône de jauge de la ligne **Cotation** cote l'élément ; une propriété se cote en la touchant, un événement ou un lien depuis son crayon (voir [évaluation]({{< relref "evaluation" >}}))
- **+** à droite des **Liens** : choisir l'autre élément (recherche, ou création sur place, qui reçoit la date de collecte), le sens, le libellé et la source
- **Modifier un lien** : le crayon d'une ligne de lien change son libellé et son sens, vu depuis l'élément affiché, ou le supprime (corbeille, deux appuis)
- **Supprimer** : **Supprimer l'élément**, en bas de la fiche, le supprime avec ses liens, après confirmation
- **Voisinage** : le **graphe du voisinage** montre l'élément au centre et ses voisins ; **1** / **2** règle le nombre de niveaux, pincer pour zoomer, toucher un voisin pour ouvrir sa fiche. Le bouton retour du téléphone revient à l'élément précédent.

---

## Ce téléphone

{{< hint warning >}}
**Copie sur le téléphone.** Le téléphone garde une copie du dossier pour fonctionner hors réseau. Sans le verrouillage ci-dessous, elle n'est pas chiffrée : protégez au moins le téléphone par un code.
{{< /hint >}}

### Verrouillage

**Réglages** → **Application** → **Verrouiller avec le téléphone** : le compagnon crée une passkey sur le téléphone, ouverte par Face ID, l'empreinte ou le code du téléphone. Elle chiffre la copie des dossiers, la liste des dossiers (avec leurs clés de partage) et les partages reçus d'autres applications en attente.

- À l'ouverture, **Déverrouiller** redemande Face ID, l'empreinte ou le code ; rien des dossiers n'est visible avant
- Après le **délai** choisi en arrière-plan (dès la mise en arrière-plan, 1, 5 ou 15 minutes), le compagnon se recouvre ; l'écran en cours (une capture commencée) est conservé dessous. Avec « dès la mise en arrière-plan », prendre une photo avec l'appareil photo redemande le déverrouillage au retour
- **Désactiver le verrouillage** remet tout en clair
- Passkey perdue (téléphone réinitialisé, passkey supprimée) : **Effacer les dossiers ZeroNeurone**, sur l'écran de verrouillage, efface tout ce que le compagnon garde ; les dossiers restent sur les postes, il suffit de rescanner leur QR code. Les modifications non envoyées sont perdues
- Proposé seulement sur les téléphones dont la passkey fournit l'extension PRF (Chrome sur Android, Safari à partir d'iOS 18). La passkey est sauvegardée par le gestionnaire de mots de passe du téléphone (Google, iCloud) : ce compte permet aussi de déverrouiller
- La passkey reste dans le gestionnaire de mots de passe après désactivation ; elle peut y être supprimée

- **Réglages** (roue dentée en haut à droite) : **Ce dossier** montre la connexion et les modifications en attente ; **Application** règle votre nom, le thème (clair, sombre ou celui du téléphone) et la langue, et donne l'à propos. Les réglages de l'application s'ouvrent aussi par la roue dentée de l'accueil
- **Oublier ce dossier** efface la copie et le lien du téléphone ; les modifications non envoyées sont perdues

### Fichiers ouverts

Un fichier reçu d'un poste reste sur le téléphone **5 jours après sa dernière ouverture**, 200 Mo au plus (les moins récemment ouverts partent d'abord) ; ensuite il est redemandé à un poste. Il est chiffré si le verrouillage est actif. **Oublier ce dossier**, **Effacer les dossiers ZeroNeurone** et l'activation ou la désactivation du verrouillage les effacent.

### iPhone : ajouter à l'écran d'accueil

Safari peut effacer les données d'un site non ouvert depuis 7 jours, captures en attente comprises. Ajoutez le compagnon à l'écran d'accueil (bouton **Partager** de Safari → **Sur l'écran d'accueil**) pour éviter cet effacement.

---

## Limites

- Ouvrir un dossier sur le téléphone télécharge son contenu et les miniatures des pièces jointes. Les fichiers ajoutés depuis un poste ne sont téléchargés qu'à leur ouverture, et seulement si un poste du dossier est en ligne ; les fichiers partagés avant la 2.93.2 et les captures du téléphone restent dans la copie
- Depuis le téléphone, un élément existant se modifie par son libellé, sa note, ses tags, ses propriétés, sa cotation, ses onglets et ses liens
- Le téléphone ne crée pas de tag : il propose ceux déjà posés sur des éléments du dossier. Les jeux de tags restent sur chaque poste : un tag jamais utilisé dans le dossier n'est pas proposé, et un tag ajouté depuis le téléphone ne change pas l'apparence de l'élément
- Une note, des tags ou des propriétés modifiées hors ligne remplacent, à la reconnexion, la version entière : si le poste a modifié la même note, les tags ou les propriétés du même élément entre-temps, une seule des deux versions reste. Évitez de modifier le même élément des deux côtés pendant que le téléphone est hors ligne
- Un dossier clôturé est en lecture seule ; la rétention, propre à chaque poste, ne s'applique pas au téléphone
- Toute personne qui a le QR code d'un poste qui modifie, ou le lien et le code d'écriture, peut lire et modifier le dossier ; le lien seul ne permet que de lire

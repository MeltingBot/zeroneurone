---
title: "Données et sécurité"
weight: 1
---

# Données et sécurité

Où vont vos données, comment les sauvegarder, les chiffrer, les faire disparaître à temps, et les cacher pendant une démo.

---

## Où sont mes données

### Mes données, elles vont où ?

Nulle part. Elles restent dans votre navigateur. Pas de serveur, pas de cloud, pas de "on analyse vos données pour améliorer nos services". Vos dossiers ne regardent que vous.

Techniquement :
- Dossiers → une base NeuroneDB par dossier, dans OPFS (un système de fichiers local)
- Fichiers joints → OPFS
- Liste des dossiers et réglages → IndexedDB (une base de données dans votre navigateur)

Détails dans [Stockage des données]({{< relref "/reference/data-storage" >}}).

### Et la carte, elle cause à qui ?

Aux fournisseurs de tuiles (OpenFreeMap, OpenStreetMap, Esri pour le satellite, et Amazon S3 pour le relief en mode 3D) : ils savent quelle région vous regardez, comme n'importe quel site de cartes. Vos éléments, eux, ne partent pas.

La **recherche de lieu** de la carte, c'est autre chose : le texte tapé part chez Nominatim (OpenStreetMap). Une adresse sensible, tapez plutôt ses coordonnées dans **Localisation**. Voir [Vue carte]({{< relref "/features/map-view#rechercher-un-lieu" >}}).

### C'est quoi la migration NeuroneDB ?

Depuis la version 3, chaque dossier peut avoir sa propre base, NeuroneDB. Elle seule accueille un DataLake (les données importées en masse). Au premier lancement, ZeroNeurone propose de migrer vos dossiers, après une sauvegarde ZIP. **Plus tard** ne change rien. Le détail est dans [Stockage des données]({{< relref "/reference/data-storage" >}}).

### Mon dossier est refusé dans un second onglet ?

Normal : un dossier migré ne s'ouvre que dans un onglet à la fois. **Ouvrir ici** le récupère : l'autre onglet enregistre et revient à l'accueil. En plein import, export ou session partagée, il garde le dossier.

### Et en navigation privée ?

Ça marche, mais sans DataLake ni fichiers joints : Safari et Firefox y refusent le stockage de fichiers. Et tout disparaît à la fermeture de la fenêtre : exportez avant.

### Comment je sauvegarde alors ?

**Export ZIP** via le menu. C'est votre bouée de sauvetage. Faites-le régulièrement. On ne le répétera jamais assez.

Flemme de faire dossier par dossier ? Icône **disque dur** de l'accueil → **Sauvegarde** → **Exporter tout**. Un seul ZIP, avec tout dedans.

### Je peux synchroniser entre mon PC et mon laptop ?

Pas automatiquement. On est local-first, pas cloud-first. Le workflow :

1. Export ZIP sur la machine A (ou **Exporter tout** pour déménager d'un coup)
2. Transfert (clé USB, email, pigeon voyageur...)
3. Import ZIP sur la machine B (rien n'est écrasé, promis)

Ou utilisez la [collaboration]({{< relref "/features/collaboration" >}}) pour travailler à plusieurs en temps réel.

### ZeroNeurone grossit, c'est normal ?

Un peu. Chaque dossier garde la trace de tout ce que vous avez bougé, retouché, supprimé. Et les anciennes versions stockaient chaque fichier joint en double. Ça pèse.

Cure d'amaigrissement : icône **disque dur** → **Maintenance** → **Tout purger**. Le contenu ne bouge pas d'un pixel, seul le superflu part. Les dossiers partagés sont dispensés. Le détail est dans [Stockage et maintenance]({{< relref "/reference/maintenance" >}}).

Un fichier que plus rien n'utilise est effacé du navigateur. Il reste listé tant qu'une annulation (Ctrl+Z) peut le rendre, ou dans un dossier partagé : panneau du dossier → **Rétention** → **Fichiers inutilisés**, pour le restaurer ou l'effacer pour de bon.

---

## Chiffrement

### C'est chiffré ?

Oui, si vous le voulez. ZeroNeurone propose un **chiffrement au repos** de toutes vos données locales :

- **AES-256-GCM** pour les données des dossiers (bases NeuroneDB, et IndexedDB pour l'ancien stockage)
- **XSalsa20-Poly1305** pour les fichiers joints (OPFS)
- **PBKDF2-SHA256** avec 600 000 itérations pour dériver la clé depuis votre mot de passe

Activez-le depuis l'icône cadenas sur la page d'accueil. Une fois activé, vos données sont illisibles sans le mot de passe.

**Ne rafraîchissez jamais la page pendant l'activation, la désactivation ou le changement de mot de passe.** L'opération chiffre/déchiffre toutes vos données une par une. L'interrompre peut les corrompre définitivement. Attendez que l'opération se termine — ça peut prendre un moment sur les gros dossiers.

### Et si je perds mon mot de passe de chiffrement ?

Vos données sont perdues. Pas de "mot de passe oublié", pas de backdoor, pas de "contactez le support". C'est le prix de la vraie sécurité. Faites un export ZIP **avant** d'activer le chiffrement, et gardez-le précieusement.

### Et face aux ordinateurs quantiques ?

ZeroNeurone n'utilise pas d'algorithme « post-quantique » (PQC), et vos données n'en ont pas besoin :

- **Chiffrement au repos et collaboration** : uniquement du chiffrement symétrique (AES-256-GCM, XSalsa20-Poly1305). Un ordinateur quantique n'en vient pas à bout : une clé de 256 bits garde l'équivalent de 128 bits de sécurité, hors de portée. Le maillon faible reste votre mot de passe : choisissez-le long.
- **Clé de collaboration** : elle est dans le lien de partage, jamais envoyée au serveur ni négociée par un échange de clés. Le point faible est le canal qui transporte le lien : messagerie et mail ne sont en général pas post-quantiques. Quelqu'un qui enregistre ce message aujourd'hui pourrait, un jour, en tirer la clé et lire la session. Pour un dossier sensible, transmettez le lien en main propre ou par un canal post-quantique (Signal, iMessage récents).
- **Deux usages ne sont pas post-quantiques** : la signature (Ed25519) qui réserve l'écriture aux détenteurs d'un lien d'écriture, et la clé du verrou du compagnon mobile (ECDH P-256). Le premier permettrait au pire de forger un droit d'écriture, pas de lire vos données. Le second protège des partages qui ne quittent pas le téléphone.

### C'est quoi WebAuthn PRF ?

Vous pouvez déverrouiller vos dossiers chiffrés avec une **clé de sécurité matérielle** (YubiKey, par exemple) au lieu de taper votre mot de passe. C'est FIDO2 Level 3 pour les connaisseurs.

Vous pouvez enregistrer plusieurs clés et les gérer depuis les paramètres de chiffrement. Le mot de passe reste toujours disponible en secours.

### Le verrouillage automatique, ça marche comment ?

Vous pouvez configurer un **délai d'inactivité** (5, 15, 30 ou 60 minutes). Si vous ne touchez plus à rien pendant ce délai, le dossier se verrouille automatiquement. Il faut re-saisir le mot de passe (ou utiliser votre clé de sécurité) pour continuer.

Vous pouvez aussi verrouiller manuellement avec **Alt+L**. Pratique quand vous allez chercher un café et que vous ne faites pas confiance à vos collègues.

---

## Rétention, partage et démo

### C'est quoi la rétention des données ?

Vous pouvez définir une **durée de rétention** par dossier (en jours). À l'expiration, quatre politiques possibles :

| Politique | Effet |
|-----------|-------|
| Avertissement | Un rappel s'affiche, c'est tout |
| Lecture seule | Le dossier est verrouillé en consultation |
| Suppression proposée | On vous suggère de supprimer |
| Rédaction permanente | Tout le texte est **irréversiblement** remplacé par des caractères de masquage |

La rédaction permanente ne plaisante pas. La structure du graphe survit, mais plus aucun contenu lisible. C'est fait pour ça.

En collab, la durée, la politique, le point de départ et la clôture sont synchronisés entre tous les participants.

### Je peux clôturer un dossier ?

Oui : panneau Détail ▸ **Dates** ▸ **Clôturer**. Le dossier passe en lecture seule jusqu'à ce que vous le rouvriez, et la rétention peut compter depuis la première clôture. Voir [Clôture et rétention]({{< relref "/features/retention" >}}).

### Je peux partager un dossier sans les noms ?

Oui : dans la fenêtre d'export, cochez **Caviarder** (en bas). Libellés, notes, sources, propriétés, géolocalisation et fichiers joints sont retirés de l'export, dans tous les formats ; la structure du graphe, les dates et les tags restent. Votre dossier n'est pas modifié. Voir [Export caviardé]({{< relref "/import-export/export#export-caviardé" >}}).

### Je fais une démo, je peux cacher certains dossiers ?

Oui : menu **⋯** de la carte → **Cacher en mode discret**, puis l'œil de l'en-tête (**Mode discret**). Les dossiers cachés deviennent des barres grises, sans nom ni dates, et la recherche ne les trouve plus. Ça marche aussi pour les DataLakes partagés. Le réglage reste sur cet appareil : il ne part ni dans un export, ni en collab. Un dossier caché que vous ouvrez s'affiche, lui, en entier. Voir [Mode discret]({{< relref "/getting-started/first-investigation#mode-discret" >}}).

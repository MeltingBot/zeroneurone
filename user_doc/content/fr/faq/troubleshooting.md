---
title: "Dépannage et support"
weight: 6
---

# Dépannage et support

Quand ça coince, ce qui vient, et où demander de l'aide.

---

## Quand ça ne marche pas

### L'appli ne charge pas

1. **Ctrl+Shift+R** (hard refresh)
2. **F12** → Console → regardez les erreurs rouges
3. Essayez un autre navigateur

Si rien ne marche, c'est peut-être nous. Ouvrez une issue.

### J'ai perdu mes données

Si vous avez vidé le cache navigateur... elles sont parties. Pour de bon.

C'est pour ça qu'on insiste sur l'export ZIP régulier. On ne juge pas, on compatit.

### L'export PNG est bizarre

- Canvas trop zoomé ? Dézoomez.
- Essayez une résolution plus basse (1x au lieu de 4x)
- Les éléments très loin du centre peuvent être coupés

### Les fichiers joints ne s'affichent pas

- Le fichier est bien dans la liste ?
- Certains formats n'ont pas de prévisualisation (mais le téléchargement marche)
- Essayez de re-télécharger pour vérifier qu'il n'est pas corrompu

### L'import CSV plante

Checklist :
- Encodage UTF-8 ? (Excel aime bien mettre autre chose)
- Colonnes `type` et `label` présentes ?
- Téléchargez notre modèle CSV et comparez

---

## Le futur

### Version mobile ?

Pas d'application, mais un **compagnon mobile** : on ouvre un dossier partagé dans le navigateur du téléphone, sans rien installer. Sur le terrain, photo, note ou position arrivent directement dans le dossier ; on y consulte aussi les éléments, la carte et la chronologie, on retouche notes, tags et propriétés, on commente. L'analyse à proprement parler reste une affaire de grand écran. Il faut partager le dossier en **mode asynchrone**, puis scanner le QR code. Détails dans [Compagnon mobile]({{< relref "/features/mobile-companion" >}}).

### Une API ?

Non plus. ZeroNeurone tourne entièrement dans votre navigateur. Pas de backend = pas d'API.

### Et si je veux une feature ?

Ouvrez une issue sur GitHub. On lit tout. On ne promet rien, mais on lit tout.

---

## Support

### Bug ?

[GitHub Issues](https://github.com/MeltingBot/zeroneurone/issues). Décrivez ce qui s'est passé, ce que vous attendiez, et si possible une capture d'écran.

### Je veux contribuer

Le code est sur GitHub, les PR sont bienvenues. Lisez le CONTRIBUTING.md d'abord.

### J'ai encore des questions

- Cette doc (vous y êtes)
- Les issues GitHub (souvent quelqu'un a déjà demandé)
- Les discussions GitHub (pour les questions ouvertes)
- [Le Discord *Oscar Zulu*](https://discord.gg/WrWZq9QY6d)


On fait de notre mieux pour répondre. Pas en temps réel, mais on répond.

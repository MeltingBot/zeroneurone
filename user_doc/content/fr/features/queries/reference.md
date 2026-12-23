---
title: "Référence ZNQuery"
weight: 1
---

# Référence du langage ZNQuery

Cette page décrit le langage en détail. Pour l'apprendre pas à pas, commencez par la [prise en main]({{< relref "_index" >}}) ; pour des exemples tout faits, voir les [recettes]({{< relref "recipes" >}}).

## Anatomie d'une requête

```
champ opérateur valeur
```

Une requête est une condition, ou plusieurs conditions combinées par `AND`, `OR`, `NOT` et des parenthèses. Elle est évaluée **séparément sur chaque élément et chaque lien** du dossier : ceux pour lesquels elle est vraie forment le résultat.

```
tag = "Personne" AND (confidence >= 70 OR source EXISTS)
```

### Écriture

| Sujet | Règle |
|-------|-------|
| Mots-clés | `AND`, `OR`, `NOT`, `IN`, `EXISTS`, `WITHIN`… en majuscules ou minuscules |
| Noms de champs | Insensibles à la casse : `Label`, `label` et `LABEL` désignent le même champ |
| Champ sans guillemets | Lettres (accents compris), chiffres, `_` et `.` : `Identité`, `from.tag`, `event.date` |
| Champ entre guillemets | Obligatoire dès qu'il y a un espace, un tiret ou un autre caractère : `"Numéro SIREN"`, `"Date de naissance"` |
| Espaces et retours à la ligne | Libres : une longue requête peut s'écrire sur plusieurs lignes |
| Commentaires | `--` jusqu'à la fin de la ligne |

```
-- sociétés peu fiables
tag = "Société"
  AND confidence < 60   -- seuil à ajuster
```

### Valeurs

| Type | Écriture | Exemples |
|------|----------|----------|
| Texte | Entre guillemets doubles. `\"` pour un guillemet, `\\` pour une barre oblique inverse | `"Jean Dupont"` |
| Nombre | Entier ou décimal, négatif possible | `70`, `3.14`, `-7` |
| Date | `AAAA-MM-JJ`, sans guillemets | `2024-03-01` |
| Booléen | `true` ou `false` | `has_geo = true` |
| Expression régulière | Entre barres obliques, avec `MATCHES` ; `i` après la seconde pour ignorer la casse | `/^[0-9]{9}$/`, `/delmas/i` |
| Liste | Entre parenthèses, séparée par des virgules, avec `IN` | `("FR", "DE")` |

Une date peut aussi s'écrire comme l'affiche la langue de l'interface : `15/01/1982` en français (jour/mois/année), `01/15/1982` en anglais américain. Les séparateurs `/`, `.` et `-` sont acceptés. Entre guillemets, c'est du texte.

Une valeur texte sans guillemets est une erreur : `tag = Personne` ne fonctionne pas, `tag = "Personne"` oui.

### Exemples

```
tag = "personne"
label CONTAINS "bank"
label LIKE "jean martn"
confidence > 70
date >= 2024-01-01
tag = "entreprise" AND country = "FR"
(tag = "personne" OR tag = "entreprise") AND confidence > 50
NOT (tag = "archivé")
in_group = "Équipe A"
in_group NOT EXISTS
```

## Combiner les conditions

| Opérateur | Sens |
|-----------|------|
| `AND` | Les deux côtés doivent être vrais |
| `OR` | Au moins un côté doit être vrai |
| `NOT` | Inverse la condition ou le groupe qui suit |
| `( )` | Regroupe pour imposer l'ordre d'évaluation |

**Priorité : `NOT`, puis `AND`, puis `OR`.** Sans parenthèses, `AND` « colle » plus fort que `OR`, ce qui surprend souvent :

```
tag = "Personne" OR tag = "Société" AND confidence > 80
```

se lit `tag = "Personne"` **OU** (`tag = "Société"` ET `confidence > 80`) : toutes les personnes, plus les sociétés fiables. Pour garder les personnes **et** sociétés fiables, parenthésez :

```
(tag = "Personne" OR tag = "Société") AND confidence > 80
```

Dans le doute, mettez des parenthèses : elles ne coûtent rien.

### Prédicat de graphe : `WITHIN n HOPS OF`

Sélectionne tous les éléments situés à **au plus `n` liens** d'un élément correspondant à une **sous-requête cible**. Utile pour explorer le voisinage : « tout ce qui est à 2 sauts d'un suspect ».

```
WITHIN 2 HOPS OF tag = "suspect"
```

- La cible est une requête entre parenthèses pour les conditions composées : `WITHIN 1 HOPS OF (tag = "suspect" AND ville = "Paris")`.
- `n` est un entier positif ou nul. `HOP` au singulier est accepté. `WITHIN 0 HOPS OF …` correspond exactement à l'ensemble cible.
- Avec `OF`, le parcours est **non orienté** (le sens des liens est ignoré). Un lien est retenu quand ses deux extrémités sont dans le rayon.
- Se combine avec les autres opérateurs : `type = "element" AND WITHIN 2 HOPS OF tag = "suspect"`, ou `NOT WITHIN 1 HOPS OF tag = "suspect"`.
- S'écrit en **mode texte** (le constructeur visuel l'affiche en lecture seule), comme `PATH` et `SHARES CONTACT` ci-dessous.

#### Sens, nombre de sauts, liens suivis

```
WITHIN 2 HOPS FROM tag = "suspect"
WITHIN 2 HOPS TO tag = "suspect"
WITHIN 2..3 HOPS OF tag = "suspect"
WITHIN 2 HOPS OF tag = "suspect" VIA (label = "appel")
WITHIN 1 HOPS FROM label = "A" VIA (date >= 2024-03-01 AND date < 2024-04-01)
```

- `FROM` suit le sens des liens depuis la cible (cible → … → élément) ; `TO` le remonte (élément → … → cible). Un lien dans les deux sens, ou sans sens, se parcourt dans les deux sens.
- `2..3` : les éléments dont le **plus court** chemin vers la cible fait 2 ou 3 liens. Un voisin direct n'est pas « à 2 sauts », même par un détour.
- `VIA` : seuls les liens qui remplissent la condition sont suivis (libellé, tags, date, propriétés). Une condition composée se met entre parenthèses. Un lien n'est retenu que s'il la remplit.

### Chemin le plus court : `PATH`

```
PATH BETWEEN label = "A" AND label = "B"
PATH FROM label = "A" TO label = "B"
PATH BETWEEN tag = "suspect" AND tag = "banque" MAX 6 HOPS
PATH FROM label = "A" TO label = "B" VIA (date >= 2024-03-01)
```

- Trouve les éléments et les liens de **tous les plus courts chemins** entre chaque élément de la première condition et chaque élément de la seconde : quand deux intermédiaires relient A à B avec le même nombre de liens, les deux sont trouvés.
- `BETWEEN … AND` ignore le sens des liens ; `FROM … TO` le suit.
- `MAX` : longueur maximale, 4 liens par défaut, 20 au plus. Une paire sans chemin assez court ne trouve rien.
- Au plus 1 000 paires de départ et d'arrivée ; au-delà, rien n'est trouvé et un message le dit.
- `VIA` comme pour `WITHIN`.

### Contact commun dans le temps : `SHARES CONTACT`

```
SHARES CONTACT WITH label = "+33600000001" WITHIN 1h
SHARES CONTACT FROM label = "+33600000001" WITHIN 1h
SHARES CONTACT TO tag = "suspect" WITHIN 30min
tag = "Personne" AND SHARES CONTACT WITH tag = "suspect" WITHIN 2d
```

- Trouve les éléments qui ont un contact en commun avec un élément de la condition, à moins de l'écart donné : par exemple, ceux qui ont appelé le même numéro que A dans l'heure.
- `FROM` : les deux liens partent d'eux vers le contact (ils l'ont appelé) ; `TO` : ils arrivent du contact ; `WITH` : peu importe le sens.
- Écart en `min` (ou `mn`), `h` ou `d`. La date d'un lien est sa date, à défaut le début de sa période ; un lien sans date ne compte pas.
- Il faut **un lien daté par appel**. Un relevé d'appels importé avec le numéro appelé en *pivot* donne un seul lien par paire de numéros, sans date : `SHARES CONTACT` n'y trouve rien, et un `VIA` sur une date n'y suit aucun lien. Importez-la avec **Chaque ligne crée** = *un lien* (De, Vers, Date début).
- Sous chaque élément trouvé, la liste du DataLake et la table des résultats disent pourquoi : le contact commun, les deux dates et leur écart (`via +33600000021 : +33600000001 12/03 18:00, +33600000023 12/03 18:20, écart 20 min`), les trois correspondances les plus serrées au plus.
- Les liens des correspondances sont trouvés aussi. Ni le contact commun, ni l'élément de départ ne le sont ; le filtre du canevas, qui garde en évidence les deux extrémités des liens trouvés, les montre pourtant.
- Au plus 1 000 éléments de départ sur le DataLake.

---

## Champs disponibles

### Champs système

| Champ | Type | Description |
|-------|------|-------------|
| `label` | texte | Nom de l'élément ou du lien |
| `_id` | texte | Identifiant interne de l'élément ou du lien, affiché au pied du panneau Détail (un clic le copie) ; une propriété nommée « id » reste interrogeable par `id` |
| `notes` | texte | Notes associées |
| `tag` | texte | Tags (correspond si au moins un tag match) |
| `confidence` | nombre | Niveau de confiance (0-100) |
| `evaluation` | texte | Cotation complète (ex. `"B2"`) |
| `evaluation.source` | texte | Code de fiabilité de la source (ex. `"B"`) |
| `evaluation.info` | texte | Code d'exactitude de l'information (ex. `"2"`) |
| `evaluation.scale` | texte | Grille de la cotation (`"europol"` ou `"admiralty"`) |
| `source` | texte | Source de l'information |
| `date` | date | Date de l'élément |
| `date.start` | date | Début de la plage de dates |
| `date.end` | date | Fin de la plage de dates |
| `created` | date | Date de création |
| `updated` | date | Date de dernière modification |
| `type` | texte | "element" ou "link" |
| `has_geo` | booléen | Possède des coordonnées géo |
| `group` | booléen | Est un groupe |
| `in_group` | texte | Nom du groupe qui contient l'élément, et des groupes qui contiennent celui-ci |
| `country` | texte | Pays (propriétés de type country) |

### Champs des liens

| Champ | Type | Description |
|-------|------|-------------|
| `from.label` | texte | Label de l'élément source |
| `from.tag` | texte | Tags de l'élément source |
| `to.label` | texte | Label de l'élément cible |
| `to.tag` | texte | Tags de l'élément cible |
| `directed` | booléen | Lien dirigé |

### Champs des événements

Les éléments peuvent contenir des **événements**. Les champs `event.*` utilisent une sémantique **ANY** : un élément correspond si au moins un de ses événements satisfait la condition.

| Champ | Type | Description |
|-------|------|-------------|
| `event.date` | date | Date de l'événement |
| `event.date.end` | date | Date de fin de l'événement |
| `event.label` | texte | Label de l'événement |
| `event.description` | texte | Description |
| `event.source` | texte | Source de l'événement |
| `event.geo` | booléen / géo | Événement géolocalisé |
| `event.confidence` | nombre | Confiance de l'événement (0-100) |
| `event.evaluation` | texte | Cotation de l'événement (ex. `"B2"`) |
| `event.evaluation.source` | texte | Code source de la cotation |
| `event.evaluation.info` | texte | Code information de la cotation |

Ces quatre champs lisent la [cotation de l'événement]({{< relref "evaluation" >}}) ; ils l'emportent sur une propriété d'événement qui porterait le même nom.

### Champs géographiques

| Champ | Type | Description |
|-------|------|-------------|
| `geo.lat` | nombre | Latitude |
| `geo.lng` | nombre | Longitude |
| `event.geo.lat` | nombre | Latitude de l'événement |
| `event.geo.lng` | nombre | Longitude de l'événement |

### Propriétés libres

Tout nom de propriété défini par l'utilisateur peut être utilisé comme champ, accents compris (`Identité = "SFR"`). Si le nom contient des espaces ou caractères spéciaux, entourez-le de guillemets :

```
"Numéro SIREN" MATCHES /^[0-9]{9}$/
ville = "Paris"
```

Un élément peut porter plusieurs fois la même propriété (après une fusion, par exemple trois « Identité ») : la condition est vraie si **une** des valeurs la remplit, et `!=` est vrai si **aucune** n'est égale. `Identité != "SFR"` écarte donc un élément qui a « SFR » parmi ses valeurs. Il en va de même pour les tags.

La [cotation d'une propriété]({{< relref "evaluation" >}}) se lit en ajoutant un suffixe à son nom : `.confidence`, `.evaluation`, `.evaluation.source`, `.evaluation.info`.

```
Téléphone.evaluation.source = "A"
"Numéro SIREN.confidence" >= 70
Téléphone.evaluation NOT EXISTS
```

Une propriété qui s'appelle réellement « Téléphone.evaluation » reste prioritaire sur le suffixe.

---

## Opérateurs

### Comparaison

| Opérateur | Description | Types |
|-----------|-------------|-------|
| `=` | Égal (insensible à la casse pour le texte) | tous |
| `!=` | Différent | tous |
| `>` | Supérieur | nombre, date |
| `<` | Inférieur | nombre, date |
| `>=` | Supérieur ou égal | nombre, date |
| `<=` | Inférieur ou égal | nombre, date |

### Texte

| Opérateur | Description |
|-----------|-------------|
| `CONTAINS` | Contient la sous-chaîne |
| `STARTS` | Commence par |
| `ENDS` | Termine par |
| `LIKE` | Approché : casse et accents ignorés, chaque mot doit ressembler à un mot du champ ou en être le début (environ 1 faute pour 5 lettres, mots de 3 lettres ou moins exacts) |
| `MATCHES` | Expression régulière |

### Ensemble

| Opérateur | Syntaxe | Description |
|-----------|---------|-------------|
| `IN` | `champ IN ("a", "b", "c")` | Le champ correspond à l'une des valeurs listées |

```
tag IN ("personne", "entreprise", "organisation")
country IN ("FR", "DE", "ES")
```

### Existence

| Opérateur | Description |
|-----------|-------------|
| `EXISTS` | Le champ existe et n'est pas vide |
| `NOT EXISTS` | Le champ n'existe pas ou est vide |

### Géographique

| Opérateur | Syntaxe | Description |
|-----------|---------|-------------|
| `NEAR` | `geo NEAR lat,lng rayon` | Proximité (distance de Haversine) |
| `INSIDE` | `geo INSIDE (lat lng, lat lng, …)` | Dans une zone (au moins 3 sommets) |

Le rayon s'exprime en **km** ou **m** :

```
geo NEAR 43.3,5.4 200km
geo NEAR 48.85,2.35 500m
event.geo NEAR 43.3,5.4 50km
geo INSIDE (48.85 2.35, 48.86 2.35, 48.86 2.36)
```

## Requêtes sur le DataLake

Quand la requête vise le DataLake (bouton **DataLake** du panneau, puis **Exécuter** ou **Ctrl+Entrée**), elle porte sur ses éléments, ou sur ses
liens avec `type = "link"`. Une requête de liens contient une période (`date`) ou un lieu (`NEAR`, `INSIDE`).

- `label` lit le libellé ou le type du lien (`label = "message"`).
- Un lien est près d'un lieu par sa position propre quand il en a une ; sinon par une position GPS de son
  appareil dans le lieu, à moins de la **marge** de temps, écrite après le rayon ou la zone (10 min par défaut) :

```
type = "link" AND label = "message" AND from.label = "Téléphone A" AND geo NEAR 48.8566,2.3522 500m 10min AND date >= 2024-03-12 AND date < 2024-03-13
type = "link" AND geo INSIDE (48.85 2.35, 48.86 2.35, 48.86 2.36) 30min
```

Le mode **Guidé** (Quoi, Qui, Où, Quand) construit ces requêtes sans les écrire ; la requête produite s'affiche
et se copie.

**Regrouper par…** (bouton en forme d'histogramme, à côté du crayon, une fois la requête finie) : choisissez un champ (`tag`, `label`, `source` ou une propriété) ; la liste donne ses valeurs parmi les éléments trouvés, les plus fréquentes d'abord (50 au plus), avec le nombre d'éléments de chacune et le nombre de valeurs différentes. C'est un `GROUP BY … COUNT` : compté par l'index du champ, sans relire les éléments ; l'index est créé la première fois, comme pour une requête. Les valeurs sont regroupées comme la requête les compare : sans tenir compte des majuscules (« Lyon » et « LYON »), et un nombre avec son écriture en texte (30007 et « 30007 ») ; le nombre d'un groupe est donc celui que trouve le clic sur sa valeur. Un élément qui porte une liste compte pour chacune de ses valeurs. Un clic sur une valeur ajoute `AND champ = "valeur"` à la requête. Au-delà de 200 000 valeurs différentes (un identifiant), rien n'est regroupé. Pour des sommes ou des moyennes, exportez le DataLake en Parquet et utilisez DuckDB.


Les prédicats de graphe (`WITHIN`, `PATH`, `SHARES CONTACT`) suivent les liens du DataLake, de l'appelant vers l'appelé. Sur le DataLake :

- `VIA` n'accepte que des dates de liens (`date >= …`, `date < …`, jointes par `AND`) ; une autre condition est refusée ;
- `PATH` et `SHARES CONTACT` ne trouvent que des éléments, pas de liens ;
- `PATH` accepte 1 000 paires de départ et d'arrivée au plus, `SHARES CONTACT` 1 000 éléments de départ.

{{< hint info >}}
La marge, `INSIDE` et la recherche par la trace GPS sont propres au DataLake : un ZN qui ne les connaît pas
refuse la requête. Sur le graphe, une requête de liens par lieu trouve peu de chose, car ses liens n'ont pas de position.
{{< /hint >}}

---

## Comportements à connaître

Les cas qui surprennent le plus souvent, avec ce qui se passe réellement. Tous les exemples ont été vérifiés sur le dossier d'exemple de la [prise en main]({{< relref "_index" >}}).

### Portée : l'onglet courant

Dans un onglet, la requête porte sur **les éléments de cet onglet** et les liens entre eux ; elle est relancée quand on change d'onglet. Sur le dossier d'exemple, `created >= 2020-01-01` ramène 20 éléments et 23 liens dans **Tous**, mais 8 éléments et 8 liens dans l'onglet « Flux financiers ». Les filtres actifs jouent de la même façon. Voir [Onglets du canvas]({{< relref "canvas-tabs#requetes-filtres-et-disposition-dans-un-onglet" >}}).

### Éléments et liens

La requête s'applique aux deux. Un lien a un libellé, des notes, une confiance, une source, des dates, des tags et des propriétés, comme un élément ; il n'a ni géolocalisation ni événements.

| Requête | Résultat sur le dossier d'exemple |
|---------|-----------------------------------|
| `confidence >= 70` | 5 éléments **et** 5 liens |
| `type = "element" AND confidence >= 70` | 5 éléments |
| `type = "link" AND confidence >= 70` | 5 liens |

### Champ absent

Quand le champ n'existe pas sur l'élément (pas de propriété `Rôle`, pas de coordonnées, pas de date), **toute condition est fausse**, sauf deux :

- `champ NOT EXISTS` est vrai ;
- `champ != valeur` est vrai.

D'où ce piège classique : `Rôle != "Suspect"` ne veut pas dire « qui a un rôle différent de suspect » mais « qui n'est pas suspect », y compris tout ce qui n'a pas de rôle. Sur le dossier d'exemple, il ramène 18 éléments et 23 liens. Pour « un rôle renseigné, autre que suspect » :

```
Rôle EXISTS AND Rôle != "Suspect"
```

### Champs à plusieurs valeurs

Les tags, `in_group`, `country` et les propriétés qui apparaissent plusieurs fois (après une fusion, par exemple) portent plusieurs valeurs. Une condition est vraie quand **l'une** d'elles la remplit. Pour `!=`, c'est l'inverse : vrai quand **aucune** n'est égale.

### Casse, accents et approximation

| Opérateur | Casse | Accents |
|-----------|-------|---------|
| `=`, `!=`, `IN` | Ignorée | Comptent : `"Societe"` ne trouve pas `Société` |
| `CONTAINS`, `STARTS`, `ENDS` | Ignorée | Comptent |
| `LIKE` | Ignorée | Ignorés, avec tolérance aux fautes de frappe |
| `MATCHES` | **Respectée**, ignorée avec `/i` | Comptent |

`MATCHES` utilise les expressions régulières de JavaScript. Une seule option : `i`, collé après la barre oblique finale, ignore la casse (`/delmas/i` trouve `Delmas` et `DELMAS`). Pour mettre une barre oblique dans le motif, faites-la précéder d'une barre inverse : `/a\/b/`. Son temps reste proportionnel à la longueur du texte : aucun motif ne peut bloquer la page. Ne sont pas pris en charge les **références arrière** (`(a)\1`, `\k<nom>`) et les **assertions avant ou arrière** (`(?=…)`, `(?!…)`, `(?<=…)`, `(?<!…)`) : un tel motif, comme une expression invalide, affiche une erreur sous la requête, qui n'est pas lancée. Même règle sur le graphe et sur le DataLake.

### Dates

- `date = 2024-03-19` compare le **jour** seul, heure ignorée.
- `>`, `<`, `>=`, `<=` comparent l'instant ; une date sans heure vaut minuit, heure locale.
- Pour un élément ou un lien, `date` est sa date, ou à défaut le **début** de sa période (`date.start`). Un élément sans date ni période n'a pas de `date`.
- `created` et `updated` sont les dates de création et de dernière modification.
- Une propriété de type date se compare de la même façon.

### Événements

Les champs `event.*` testent les événements d'un élément avec une logique **« au moins un »** : `event.date >= 2024-04-01 AND event.label = "Dépôt"` est vrai si l'élément a un événement qui remplit les deux conditions **ou** deux événements différents dont chacun en remplit une. Il n'existe pas de moyen de lier deux conditions au **même** événement.

{{< hint warning >}}
Les liens n'ont pas d'événements : toute condition `event.*` est fausse sur un lien.
{{< /hint >}}

### Géographie

`geo NEAR lat,lng rayon` compare au point de l'élément (le centre pour une zone). `event.geo NEAR …` compare aux événements géolocalisés. Un élément sans coordonnées n'est jamais « près » de rien. Le rayon est en `km` ou en `m` ; sans unité, c'est en kilomètres.

## Erreurs

Quand la requête est invalide, le panneau affiche un message en anglais sous l'éditeur et **n'applique pas la requête** : l'ancien résultat disparaît tant que le texte n'est pas correct.

| Message | Cause habituelle |
|---------|------------------|
| `Expected value, got IDENTIFIER 'x'` | Valeur texte sans guillemets |
| `Expected value, got EOF ''` | Requête arrêtée après l'opérateur |
| `Expected field name, got EOF ''` | Requête arrêtée après `AND`, `OR` ou `NOT` |
| `Expected operator after field 'x'` | Opérateur oublié ou mal écrit après le champ `x` |
| `Unexpected character: '['` | `IN [...]` : les listes s'écrivent avec des parenthèses |
| `Unterminated string` | Guillemet fermant manquant |
| `Unexpected token ')'` | Parenthèse en trop ou mal placée |
| `Expected a number of hops after WITHIN` | `WITHIN HOPS OF …` : il manque le nombre |
| `Expected 'HOPS' after the hop count` | `WITHIN 2 OF …` : il manque `HOPS` |

Un champ qui n'existe nulle part n'est pas une erreur : la requête est valide, elle ne trouve simplement rien. Une faute de frappe sur un nom de propriété donne donc zéro résultat sans message. L'autocomplétion évite l'écueil.

## Ce que ZNQuery ne fait pas

ZNQuery sélectionne, il ne calcule pas :

- **pas de tri ni de comptage** : « les éléments qui ont plus de cinq liens » relève des [Insights]({{< relref "graph-analysis" >}}) ;
- **pas de comparaison entre deux champs** : `date.end > date.start` n'existe pas, une valeur est toujours une constante ;

---

**Voir aussi** : [Prise en main]({{< relref "_index" >}}) | [Recettes]({{< relref "recipes" >}}) | [Résultats et intégrations]({{< relref "results" >}})

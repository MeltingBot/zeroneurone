import { pick, randInt, type Rng } from './rng';

// Messages courts générés à partir de modèles de phrases par thème.
// Le thème n'est pas écrit dans les messages : il sert de vérité de terrain pour la recherche sémantique.

export type Theme = 'banal' | 'rendez-vous' | 'logistique' | 'argent';

const PRENOMS = ['Alex', 'Sam', 'Charlie', 'Camille', 'Dom', 'Lou', 'Max', 'Noa', 'Eden', 'Sacha'];
const LIEUX = ['la gare', 'le parking', "l'entrepôt", 'le bar', 'chez moi', 'le rond-point', 'la station', 'le marché'];
const OBJETS = ['les cartons', 'le colis', 'la voiture', 'les affaires', 'le matériel', 'la marchandise'];
const JOURS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
const PLATS = ['des pâtes', 'une pizza', 'du poulet', 'une salade', 'des crêpes'];

const TEMPLATES: Record<Theme, readonly string[]> = {
  banal: [
    'Tu rentres à quelle heure ce soir ?',
    'On mange {plat} ce soir, ça te va ?',
    "J'ai raté le bus, j'arrive en retard",
    'Bon anniversaire {prenom} !',
    'Tu as vu le match hier ?',
    "N'oublie pas d'acheter du pain",
    'Je suis chez le médecin, je te rappelle après',
    'Il pleut encore, quelle misère',
    'Tu peux passer prendre les enfants ?',
    'Merci pour hier, c’était sympa',
    "Je regarde un film, on s'appelle demain",
    'Ma batterie est presque vide',
    "Tu as des nouvelles de {prenom} ?",
    'Je pars en vacances {jour} prochain',
  ],
  'rendez-vous': [
    'On se retrouve à {heure} devant {lieu}',
    'Rendez-vous {jour} soir, même endroit',
    'Je serai à {lieu} vers {heure}',
    "C'est toujours bon pour {jour} ?",
    'Même heure que la dernière fois',
    'Décalé à {heure}, préviens les autres',
    'Retrouve-moi à {lieu}, pas de téléphone',
    'On se voit {jour}, comme prévu',
  ],
  logistique: [
    'Tu peux récupérer {objet} à {lieu} ?',
    '{objet} sont arrivés, je les dépose {jour}',
    'Il faut déplacer {objet} avant {heure}',
    'Le camion passe {jour} matin à {lieu}',
    "J'ai chargé {objet} dans le coffre",
    'Prévois de la place pour {objet}',
    "Laisse {objet} à {lieu}, quelqu'un passera",
  ],
  argent: [
    "Tu me dois encore {montant} euros",
    "J'ai fait le virement de {montant} €",
    'Apporte {montant} en liquide {jour}',
    'Le compte est vide, il faut {montant} de plus',
    'Partage en parts égales, {montant} chacun',
    'Rembourse-moi les {montant} avant {jour}',
  ],
};

function heure(rng: Rng): string {
  return `${17 + randInt(rng, 6)}h${pick(rng, ['', '15', '30', '45'])}`;
}

export function message(rng: Rng, theme: Theme): string {
  return pick(rng, TEMPLATES[theme]).replace(/\{(\w+)\}/g, (_, slot: string) => {
    switch (slot) {
      case 'prenom':
        return pick(rng, PRENOMS);
      case 'lieu':
        return pick(rng, LIEUX);
      case 'objet':
        return pick(rng, OBJETS);
      case 'jour':
        return pick(rng, JOURS);
      case 'plat':
        return pick(rng, PLATS);
      case 'heure':
        return heure(rng);
      case 'montant':
        return String((1 + randInt(rng, 40)) * 50);
      default:
        throw new Error(`Emplacement inconnu dans un modèle de message : ${slot}`);
    }
  });
}

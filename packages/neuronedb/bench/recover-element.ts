// Élément simulé d'un référentiel de sites, partagé par les bancs de la récupération (Node et navigateur).

const OPS = ['ORANGE', 'SFR', 'FREE MOBILE', 'BOUYGUES TELECOM'];

/** Un élément simulé d'un référentiel de sites, de la forme qu'écrit l'import en masse de ZN. */
export function element(i: number): object {
  const s = i >> 2;
  return {
    id: `array:sites:${i + 1}`, label: `${30000 + s} ${OPS[i % 4]}`, kind: 'Relais', source: 'sites.csv',
    position: { x: (i % 1000) * 120, y: Math.floor(i / 1000) * 120 },
    geo: { lat: 45 + (s % 3000) / 1000, lng: 2 + Math.floor(s / 3000) / 1000 },
    properties: {
      id: String(i + 1), operateur: OPS[i % 4], sup_id: String(30000 + s), sta_nm: `00${32750000 + s}`,
      commune: `Commune ${Math.floor(s / 5)} sur Rivière`, code_insee: String(10000 + (s % 35000)), statut: 'En service',
      systeme: ['GSM 900', 'UMTS 2100', 'LTE 800', '5G NR 3500'][i % 4], bande: i % 7,
      date_service: `${2010 + (s % 14)}-0${1 + (s % 9)}-1${s % 9}`, hauteur: s % 120,
    },
  };
}

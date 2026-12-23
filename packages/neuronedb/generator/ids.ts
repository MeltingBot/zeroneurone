// Identifiants simulés, choisis pour ne jamais correspondre à des identifiants réels :
// - MSISDN sous l'indicatif +999 (réservé par l'UIT, attribué à aucun pays) ;
// - IMEI dont le TAC commence par « 00 » (plage réservée aux terminaux de test) ;
// - cellules sous MCC/MNC 001-01 (réseau de test).

const MSISDN_SPACE = 100_000_000;
// Multiplicateur premier avec 10^8 : la permutation i -> (i * A + B) mod 10^8 est bijective.
const MSISDN_MUL = 387_420_489;
const MSISDN_ADD = 12_345_677;

export function personMsisdn(index: number): string {
  const n = (index * MSISDN_MUL + MSISDN_ADD) % MSISDN_SPACE;
  return `+9996${String(n).padStart(8, '0')}`;
}

export function serviceMsisdn(index: number): string {
  return `+99980000${String(index + 100).padStart(4, '0')}`;
}

const IMEI_SERIAL_SPACE = 1_000_000;
const IMEI_SERIAL_MUL = 7_919;

function luhnDigit(digits: string): number {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return (10 - (sum % 10)) % 10;
}

/** IMEI de 15 chiffres : TAC de test (8), numéro de série (6), clé de Luhn (1). */
export function imei(index: number, model: number): string {
  const tac = `00${String(100_000 + model * 137).padStart(6, '0')}`;
  const serial = String((index * IMEI_SERIAL_MUL + 1) % IMEI_SERIAL_SPACE).padStart(6, '0');
  const body = tac + serial;
  return body + luhnDigit(body);
}

export function isValidImei(value: string): boolean {
  return /^\d{15}$/.test(value) && luhnDigit(value.slice(0, 14)) === Number(value[14]);
}

/** Identifiant de cellule au format MCC-MNC-LAC-CI. */
export function cellId(site: number, sector: number): string {
  const lac = 100 + Math.floor(site / 50);
  const ci = 10_000 + site * 3 + sector;
  return `001-01-${lac}-${ci}`;
}

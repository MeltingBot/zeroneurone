import { describe, it, expect } from 'vitest';
import { csvBytesToRecords, csvToRecords, detectCSVDelimiter, firstCSVRecord, isNativeCSV, splitCSVRecords } from '../csv';

describe('csvToRecords', () => {
  it('reads rows as records keyed by header, with any delimiter', () => {
    const { headers, records } = csvToRecords('﻿Raison sociale;Ville\n"Acme; SA";Paris\nBeta;Lyon\n');
    expect(headers).toEqual(['Raison sociale', 'Ville']);
    expect(records).toEqual([
      { 'Raison sociale': 'Acme; SA', Ville: 'Paris' },
      { 'Raison sociale': 'Beta', Ville: 'Lyon' },
    ]);
  });

  it('keeps every column: empty and duplicate headers get a numbered name', () => {
    const { headers } = csvToRecords('nom,,nom\na,b,c');
    expect(headers).toEqual(['nom', 'column_2', 'nom_2']);
  });

  it('keeps line breaks inside quoted cells', () => {
    const { records } = csvToRecords('a,b\n"ligne 1\nligne 2",x');
    expect(records[0].a).toBe('ligne 1\nligne 2');
  });

  it('detects a pipe delimiter', () => {
    const { headers, records } = csvToRecords('nom|ville\nAlice|Paris, 75');
    expect(headers).toEqual(['nom', 'ville']);
    expect(records[0]).toEqual({ nom: 'Alice', ville: 'Paris, 75' });
  });

  it('splits on the delimiter given, whatever detection says', () => {
    const { headers, records } = csvToRecords('nom#ville,pays\nAlice#Paris,France', '#');
    expect(headers).toEqual(['nom', 'ville,pays']);
    expect(records[0]).toEqual({ nom: 'Alice', 'ville,pays': 'Paris,France' });
  });
});

describe('detectCSVDelimiter', () => {
  it('picks the most frequent delimiter of the header, comma on a tie or none', () => {
    expect(detectCSVDelimiter('a|b|c\n1|2|3')).toBe('|');
    expect(detectCSVDelimiter('a\tb\n1\t2')).toBe('\t');
    expect(detectCSVDelimiter('a,b|c\n1,2|3')).toBe(',');
    expect(detectCSVDelimiter('"a|b";c\n1;2')).toBe(';');
    expect(detectCSVDelimiter('seul\n1')).toBe(',');
  });
});

describe('isNativeCSV', () => {
  it('native: label column, link ends, or a type column of ZN values', () => {
    expect(isNativeCSV('label,ville\nAlice,Paris')).toBe(true);
    expect(isNativeCSV('de,vers,label\nA,B,connaît')).toBe(true);
    expect(isNativeCSV('type,label,de,vers\nelement,A,,\nlien,x,A,B\nevent,Rencontre,A,')).toBe(true);
  });

  it('not native: other columns, or a type column from another tool', () => {
    expect(isNativeCSV('Raison sociale,SIREN\nAcme,123')).toBe(false);
    expect(isNativeCSV('name,type\nAlice,Facebook\nBob,SIM')).toBe(false);
    expect(isNativeCSV('source,montant\nbanque,12')).toBe(false);
  });
});

describe('firstCSVRecord', () => {
  it('gives the first record of splitCSVRecords without splitting the rest', () => {
    const cases = [
      'a;b\nc;d',
      '\n\n  \na,b\r\nc,d',
      'a,b\r\n1,2\r\n',
      '"x\ny",z\n1,2',
      '"x\r\ny",z\r\n1,2',
      'a,"b\nc\n',
      '',
      '\n\n',
      'only',
      '"",a\n"q""q",b',
    ];
    for (const c of cases) expect(firstCSVRecord(c), JSON.stringify(c)).toBe(splitCSVRecords(c)[0] ?? '');
  });

  it('decides a native CSV from its header, the rows read only for a type column', () => {
    expect(isNativeCSV('nom;ville\nA;B')).toBe(true);
    expect(isNativeCSV('﻿de,vers\nA,B')).toBe(true);
    expect(isNativeCSV('id;operateur\n1;ORANGE')).toBe(false);
    expect(isNativeCSV('type,label\nelement,A\nlien,B')).toBe(true);
    expect(isNativeCSV('type,label\ncompte courant,A')).toBe(false);
  });
});

describe('csvToRecords on many rows', () => {
  it('gives every value as written, shared columns or not (a column of unique ids stops being shared)', () => {
    const N = 120_000;
    const rows = ['id;op;adresse longue du support;note'];
    for (let i = 0; i < N; i++) rows.push(`${i};${['ORANGE', 'SFR'][i % 2]};${`${Math.floor(i / 7)} rue de la République prolongée`};"a; b ""${i % 3}"""`);
    const { headers, records } = csvToRecords(rows.join('\r\n'));
    expect(headers).toEqual(['id', 'op', 'adresse longue du support', 'note']);
    expect(records.length).toBe(N);
    for (const i of [0, 1, 6, 7, 49_999, 50_001, 119_999]) {
      expect(records[i]).toEqual({ id: String(i), op: ['ORANGE', 'SFR'][i % 2], 'adresse longue du support': `${Math.floor(i / 7)} rue de la République prolongée`, note: `a; b "${i % 3}"` });
    }
  });
});

describe('csvBytesToRecords', () => {
  it('reads the bytes of a file as csvToRecords reads its text', () => {
    const cases = [
      'a;b\nc;d',
      '﻿nom,ville\r\nÉmile,Zoé\r\n\r\nŒuvre,"Lyon, 3e"\r\n',
      'h1,h2\n"x\ny",z\n"q""q",w\n',
      'h1\th2\n1\t2\n',
      'only\n',
      '',
      '\n\n',
      'a,a,\n1,2,3',
    ];
    const enc = new TextEncoder();
    for (const c of cases) expect(csvBytesToRecords(enc.encode(c)), JSON.stringify(c)).toEqual(csvToRecords(c));
  });
});

// Mode partagé entre onglets (`open({ shared: true })`), dans un vrai navigateur : plusieurs pages d'un
// même contexte ouvrent la même base. Chaque scénario prend un contexte neuf (OPFS vide).

import type { Browser, BrowserContext, Page } from 'playwright';

type Report = (name: string, ok: boolean, detail?: string) => void;

/** Code des pages : `window.NDB`, et une clé de test commune (32 octets fixes, simulés). */
const KEY = 'Array.from({ length: 32 }, (_, i) => i + 1)';

export async function sharedTests(name: string, browser: Browser, newContext: (name: string, b: Browser) => Promise<BrowserContext>, url: (p: string) => string, report: Report): Promise<void> {
  const open = async (ctx: BrowserContext): Promise<Page> => {
    const p = await ctx.newPage();
    await p.goto(url('tabs.html'));
    await p.waitForFunction(() => (window as unknown as { ready?: boolean }).ready === true);
    await p.evaluate(`window.K = new Uint8Array(${KEY}); window.K2 = new Uint8Array(32).fill(7); window.changes = 0;`);
    return p;
  };
  /** Ouvre la base `base` en mode partagé dans la page ; rend le rôle, ou le code d'erreur. */
  const join = (p: Page, base: string, key: 'K' | 'K2' | null = 'K', extra = '') =>
    p.evaluate(`(async () => {
      try {
        window.db = await window.NDB.open({ name: ${JSON.stringify(base)}, shared: true${key ? `, key: window.${key}` : ''}${extra} });
        window.db.onLeaderChange(() => { window.changes++; });
        return window.db.role;
      } catch (e) { return 'ERR:' + e.code; }
    })()`) as Promise<string>;
  const ev = <T>(p: Page, code: string) => p.evaluate(`(async () => { try { return await (async () => { ${code} })(); } catch (e) { return 'ERR:' + e.code + ':' + e.message; } })()`) as Promise<T>;

  // 1. Meneur et suiveur : écritures croisées, valeurs typées, abonnement, idSet par onglet.
  {
    const ctx = await newContext(name, browser);
    try {
      const a = await open(ctx);
      const b = await open(ctx);
      const ra = await join(a, 'partage');
      const rb = await join(b, 'partage');
      report(`${name} : partagé, rôles`, ra === 'leader' && rb === 'follower', `${ra}/${rb}`);
      await ev(b, `await db.putMany('c', [{ id: 'x', v: 1, d: new Date(5), u: undefined }]);`);
      const seenA = await ev<string>(a, `const d = await db.get('c', 'x'); return JSON.stringify(d);`);
      // Ce qui n'est pas du JSON est refusé dans l'onglet, chez le suiveur comme chez le meneur (rien d'écrit)
      const refused = await Promise.all([b, a].map((p) => ev<string>(p, `
        const out = [];
        for (const doc of [{ id: 'bad', n: NaN }, { id: 'bad', u: [undefined] }, { id: 'bad', f: () => 1 }]) {
          try { await db.putMany('c', [doc]); out.push('écrit'); } catch (e) { out.push(e.code); }
        }
        return out.join(',') + ':' + JSON.stringify(await db.get('c', 'bad'));`)));
      report(`${name} : partagé, documents non JSON refusés (suiveur, meneur)`, refused.every((r) => r === 'INVALID,INVALID,INVALID:null'), refused.join(' | '));
      await ev(a, `await db.putMany('c', [{ id: 'y', v: 2 }]);`);
      const seenB = await ev<string>(b, `const d = await db.get('c', 'y'); const x = await db.get('c', 'x'); return JSON.stringify(d) + '|' + JSON.stringify(x);`);
      // Le suiveur lit exactement ce que lit le meneur (documents rangés en JSON : la date en texte).
      report(`${name} : partagé, écritures croisées`, seenA.includes('"v":1') && seenA.includes('"d":"1970-01-01T00:00:00.005Z"') && seenB === `{"id":"y","v":2}|${seenA}`, `${seenA} | ${seenB}`);
      const typed = await ev<string>(b, `
        await db.ensureCollection('e', { edges: { from: 'from', to: 'to', at: 'at' } });
        await db.putMany('e', [{ id: 'e1', from: 'p', to: 'q', at: 10 }, { id: 'e2', from: 'p', to: 'r', at: 20 }]);
        const h = await db.histogram('e', 'p', { buckets: 2 });
        return (h.counts instanceof Uint32Array) + ':' + Array.from(h.counts).join(',');`);
      report(`${name} : partagé, tableaux typés au suiveur`, typed === 'true:1,1', typed);
      const live = await ev<string>(b, `
        const got = [];
        const stop = await db.subscribe({ op: 'get', collection: 'c', id: 'z' }, (r) => got.push(r === null ? null : r.v));
        window.got = got; window.stop = stop; return 'ok';`);
      await ev(a, `await db.putMany('c', [{ id: 'z', v: 9 }]);`);
      await b.waitForFunction(() => ((window as unknown as { got: unknown[] }).got ?? []).length >= 2, null, { timeout: 10_000 }).catch(() => {});
      const got = await ev<string>(b, `await window.stop(); return JSON.stringify(window.got);`);
      report(`${name} : partagé, abonnement d'un suiveur`, live === 'ok' && got === '[null,9]', got);
      const sets = await ev<string>(b, `
        await db.ensureIndex('c', 'v');
        const s = [];
        for (let i = 0; i < 16; i++) s.push(await db.idSet(['x', 'y']));
        let over = 'accepté';
        try { await db.idSet(['x']); } catch (e) { over = e.code; }
        window.sets = s;
        const g = await db.countBy('c', 'v', { idSet: s[0] });
        return over + ':' + g.total;`);
      const stolen = await ev<string>(a, `const s = ${JSON.stringify('ids1')}; try { await db.countBy('c', 'v', { idSet: s }); return 'lu'; } catch (e) { return e.code; }`);
      report(`${name} : partagé, idSet par onglet (16 au plus, ceux d'un autre onglet inconnus)`, sets === 'INVALID:2' && stolen === 'INVALID', `${sets} | ${stolen}`);
    } finally {
      await ctx.close();
    }
  }

  // 2. Refus : sans mode partagé de part ou d'autre (BUSY), mauvaise clé ou sans clé (WRONG_KEY), autre version.
  {
    const ctx = await newContext(name, browser);
    try {
      const a = await open(ctx);
      const b = await open(ctx);
      await join(a, 'refus');
      const plain = await ev<string>(b, `await NDB.open({ name: 'refus', key: K }); return 'accepté';`);
      const wrong = await join(b, 'refus', 'K2');
      const none = await join(b, 'refus', null);
      const c = await open(ctx);
      await ev(c, `window.solo = await NDB.open({ name: 'solo' }); return 1;`);
      const onSolo = await join(b, 'solo', null);
      // Hello d'une autre version, posté à la main.
      const version = await ev<string>(c, `
        const id = 'sonde-version';
        const inbox = new BroadcastChannel('neuronedb:refus:to:' + id);
        const r = new Promise((res) => { inbox.onmessage = (e) => res(e.data.t + ':' + e.data.reason); setTimeout(() => res('rien'), 3000); });
        new BroadcastChannel('neuronedb:refus:req').postMessage({ t: 'hello', c: id, protocol: 999, format: 13, keyed: true });
        return await r;`);
      report(
        `${name} : partagé, refus (sans mode partagé, clé, version)`,
        plain.startsWith('ERR:BUSY') && wrong === 'ERR:WRONG_KEY' && none === 'ERR:WRONG_KEY' && onSolo === 'ERR:BUSY' && version === 'denied:version',
        `${plain.slice(0, 8)} ${wrong} ${none} ${onSolo} ${version}`,
      );
    } finally {
      await ctx.close();
    }
  }

  // 3. Message rejoué sur le canal : ignoré.
  {
    const ctx = await newContext(name, browser);
    try {
      const a = await open(ctx);
      const b = await open(ctx);
      const spy = await open(ctx);
      await join(a, 'rejeu');
      await join(b, 'rejeu');
      await ev(spy, `window.frames_ = []; const ch = new BroadcastChannel('neuronedb:rejeu:req'); ch.onmessage = (e) => { if (e.data.t === 'msg') window.frames_.push(e.data); }; window.ch = ch; return 1;`);
      await ev(b, `await db.putMany('c', [{ id: 'r', v: 1 }]);`);
      await ev(a, `await db.deleteMany('c', ['r']);`);
      const n = await ev<number>(spy, `for (const f of window.frames_) window.ch.postMessage(f); return window.frames_.length;`);
      await new Promise((r) => setTimeout(r, 500));
      const after = await ev<string>(a, `return JSON.stringify(await db.get('c', 'r'));`);
      report(`${name} : partagé, message rejoué ignoré`, n > 0 && after === 'null', `${n} messages rejoués, ${after}`);
    } finally {
      await ctx.close();
    }
  }

  // 4. Relève douce (close du meneur), puis libération de l'état des suiveurs partis (bye, onglet fermé).
  {
    const ctx = await newContext(name, browser);
    try {
      const a = await open(ctx);
      const b = await open(ctx);
      await join(a, 'releve');
      await join(b, 'releve');
      await ev(a, `await db.putMany('c', [{ id: 'k', v: 1 }]); return 1;`);
      const t0 = Date.now();
      await ev(a, `await db.close(); return 1;`);
      await b.waitForFunction(() => (window as unknown as { db: { role: string } }).db.role === 'leader', null, { timeout: 15_000 }).catch(() => {});
      const ms = Date.now() - t0;
      const state = await ev<string>(b, `const d = await db.get('c', 'k'); await db.putMany('c', [{ id: 'k2', v: 2 }]); return db.role + ':' + window.changes + ':' + d.v;`);
      report(`${name} : partagé, relève après fermeture du meneur`, state === 'leader:1:1', `${state}, ${ms} ms`);
      // 6 suiveurs successifs prennent 16 idSet chacun (96 > 64 au total) : ceux qui partent doivent rendre les leurs.
      let ok = true;
      const detail: string[] = [];
      for (let i = 0; i < 6; i++) {
        const f = await open(ctx);
        const r = await join(f, 'releve');
        const s = await ev<string>(f, `for (let i = 0; i < 16; i++) await db.idSet(['k']); return 'ok';`);
        detail.push(`${r}:${s.slice(0, 12)}`);
        if (r !== 'follower' || s !== 'ok') ok = false;
        if (i % 2 === 0) await ev(f, `await db.close(); return 1;`);
        else await f.close(); // fermeture brutale : le meneur obtient son verrou de client
        await new Promise((r) => setTimeout(r, 200));
      }
      report(`${name} : partagé, état des suiveurs partis libéré (bye, onglet fermé)`, ok, detail.join(' '));
    } finally {
      await ctx.close();
    }
  }

  // 5. Fermeture brutale du meneur pendant des écritures d'un suiveur : relève, aucune écriture confirmée perdue.
  {
    const ctx = await newContext(name, browser);
    try {
      const a = await open(ctx);
      const b = await open(ctx);
      await join(a, 'brutal');
      await join(b, 'brutal');
      await ev(b, `
        window.ok = []; window.unknown = 0; window.other = [];
        window.writing = (async () => {
          for (let i = 0; i < 400; i++) {
            try { await db.putMany('c', [{ id: 'w' + i, v: i }]); window.ok.push('w' + i); }
            catch (e) { if (e.code === 'UNKNOWN_OUTCOME') window.unknown++; else window.other.push(e.code); }
          }
        })();
        return 1;`);
      await b.waitForFunction(() => (window as unknown as { ok: string[] }).ok.length >= 20, null, { timeout: 15_000 });
      const t0 = Date.now();
      await a.close(); // sans close() : onglet fermé
      await b.waitForFunction(() => (window as unknown as { db: { role: string } }).db.role === 'leader', null, { timeout: 15_000 }).catch(() => {});
      const ms = Date.now() - t0;
      const r = await ev<string>(b, `
        await window.writing;
        const docs = await db.getMany('c', window.ok);
        const lost = docs.filter((d) => d === null).length;
        return db.role + ':' + window.ok.length + ':' + window.unknown + ':' + lost + ':' + window.other.join(',');`);
      const [role, okN, , lost, other] = r.split(':');
      report(`${name} : partagé, relève après fermeture brutale du meneur`, role === 'leader' && Number(okN) > 20 && lost === '0' && other === '', `${r} (rôle:confirmées:inconnues:perdues:autres), ${ms} ms`);
      // Un onglet de plus après la relève : il suit le nouveau meneur (la marque du mode partagé a été reprise).
      const c = await open(ctx);
      const rc = await join(c, 'brutal');
      const rcRead = await ev<string>(c, `return JSON.stringify((await db.get('c', 'w0'))?.v ?? null);`);
      report(`${name} : partagé, nouvel onglet après la relève`, rc === 'follower' && rcRead === '0', `${rc}, ${rcRead}`);
    } finally {
      await ctx.close();
    }
  }

  // 7. Base en clair, trois onglets : le meneur ferme, un suiveur prend la relève, l'autre suit le nouveau meneur.
  {
    const ctx = await newContext(name, browser);
    try {
      const a = await open(ctx);
      const b = await open(ctx);
      const c = await open(ctx);
      const roles = [await join(a, 'clair', null), await join(b, 'clair', null), await join(c, 'clair', null)].join('/');
      await ev(c, `await db.putMany('c', [{ id: 'm', v: 1 }]); window.s = await db.idSet(['m']); return 1;`);
      await ev(a, `await db.close(); return 1;`);
      await Promise.all([b, c].map((p) => p.waitForFunction(() => (window as unknown as { changes: number }).changes >= 1, null, { timeout: 15_000 }).catch(() => {})));
      const after = [
        await ev<string>(b, `await db.putMany('c', [{ id: 'm2', v: 2 }]); return db.role + ':' + (await db.get('c', 'm')).v;`),
        await ev<string>(c, `const lost = await db.countBy('c', 'v', { idSet: window.s }).then(() => 'gardé', (e) => e.code); await db.putMany('c', [{ id: 'm3', v: 3 }]); return db.role + ':' + (await db.get('c', 'm2')).v + ':' + lost;`),
      ].sort();
      // Le suiveur qui prend la relève et celui qui suit le nouveau meneur ; l'ensemble d'ids de c est perdu avec l'ancien meneur.
      const outcome = after.join(' | ');
      const ok = roles === 'leader/follower/follower' && (outcome === 'follower:2:INVALID | leader:1' || outcome === 'follower:1 | leader:2:INVALID');
      report(`${name} : partagé, base en clair, relève à trois onglets`, ok, `${roles} → ${outcome}`);
    } finally {
      await ctx.close();
    }
  }

  // 8. Meneur qui ne répond pas (verrous tenus sans Worker) : ouverture refusée après le délai (CLOSED).
  {
    const ctx = await newContext(name, browser);
    try {
      const a = await open(ctx);
      const b = await open(ctx);
      await ev(a, `for (const n of ['neuronedb:muet', 'neuronedb:muet:shared']) navigator.locks.request(n, () => new Promise(() => {})); await new Promise((r) => setTimeout(r, 100)); return 1;`);
      const t0 = Date.now();
      const r = await join(b, 'muet', 'K', ', sharedTimeoutMs: 1000');
      const ms = Date.now() - t0;
      report(`${name} : partagé, meneur muet : refus après le délai`, r === 'ERR:CLOSED' && ms >= 900 && ms < 5000, `${r}, ${ms} ms`);
    } finally {
      await ctx.close();
    }
  }

  // 9. Ouverture attaquée (base chiffrée) : fausse annonce d'un meneur, défi rejoué, accueil sans preuve.
  //    Le suiveur rouvre sa session avec le vrai meneur (nouvelle clé), sans rien accepter de l'attaquant.
  {
    const ctx = await newContext(name, browser);
    try {
      const a = await open(ctx);
      const b = await open(ctx);
      const spy = await open(ctx);
      await ev(spy, `
        window.got = { hello: null, challenge: null, frames: [] };
        const req = new BroadcastChannel('neuronedb:attaque:req');
        req.onmessage = (e) => {
          if (e.data.t === 'hello' && window.got.hello === null) {
            window.got.hello = e.data.c;
            const inbox = new BroadcastChannel('neuronedb:attaque:to:' + e.data.c);
            inbox.onmessage = (m) => { if (m.data.t === 'challenge' && window.got.challenge === null) window.got.challenge = m.data; };
            window.inbox = inbox;
          }
          if (e.data.t === 'msg') window.got.frames.push(e.data);
        };
        return 1;`);
      await join(a, 'attaque');
      await join(b, 'attaque');
      await ev(b, `await db.putMany('c', [{ id: 'avant', v: 1 }]); return 1;`);
      const attack = await ev<string>(spy, `
        const g = window.got;
        if (g.challenge === null) return 'pas de défi capté';
        new BroadcastChannel('neuronedb:attaque').postMessage({ t: 'leader', leader: 'faux-meneur' });
        const to = new BroadcastChannel('neuronedb:attaque:to:' + g.hello);
        await new Promise((r) => setTimeout(r, 20));
        to.postMessage(g.challenge);
        to.postMessage({ t: 'welcome', leader: g.challenge.leader });
        return 'ok:' + g.frames.length;`);
      // Le suiveur doit retrouver le vrai meneur (au besoin après un refus : nouvel essai dans une seconde).
      const after = await ev<string>(b, `
        const t = performance.now();
        for (;;) {
          try { await db.putMany('c', [{ id: 'apres', v: 2 }]); break; }
          catch (e) { if (performance.now() - t > 10000) return 'ERR:' + e.code; await new Promise((r) => setTimeout(r, 200)); }
        }
        return db.role + ':' + Math.round(performance.now() - t);`);
      // Les messages captés avant l'attaque (ancienne session), rejoués : ignorés.
      await ev(a, `await db.deleteMany('c', ['avant']); return 1;`);
      await ev(spy, `const ch = new BroadcastChannel('neuronedb:attaque:req'); for (const f of window.got.frames) ch.postMessage(f); return 1;`);
      await new Promise((r) => setTimeout(r, 500));
      const seen = await ev<string>(a, `return JSON.stringify([await db.get('c', 'avant'), (await db.get('c', 'apres'))?.v]);`);
      report(`${name} : partagé, ouverture attaquée (annonce, défi rejoué, faux accueil)`, attack.startsWith('ok:') && after.startsWith('follower:') && seen === '[null,2]', `${attack} | ${after} ms | ${seen}`);
    } finally {
      await ctx.close();
    }
  }

  // 10. Meneur qui accueille puis se tait (faux meneur en clair) : les requêtes échouent après le délai (CLOSED).
  {
    const ctx = await newContext(name, browser);
    try {
      const a = await open(ctx);
      const b = await open(ctx);
      await ev(a, `
        for (const n of ['neuronedb:silence', 'neuronedb:silence:shared']) navigator.locks.request(n, () => new Promise(() => {}));
        const req = new BroadcastChannel('neuronedb:silence:req');
        req.onmessage = (e) => { if (e.data.t === 'hello') new BroadcastChannel('neuronedb:silence:to:' + e.data.c).postMessage({ t: 'welcome', leader: 'muet' }); };
        window.req = req;
        await new Promise((r) => setTimeout(r, 100));
        return 1;`);
      const role = await join(b, 'silence', null, ', sharedTimeoutMs: 1000');
      const r = await ev<string>(b, `const t = performance.now(); try { await db.get('c', 'x'); return 'lu'; } catch (e) { return e.code + ':' + Math.round(performance.now() - t); }`);
      const [code, ms] = r.split(':');
      report(`${name} : partagé, meneur silencieux après l'accueil : CLOSED après le délai`, role === 'follower' && code === 'CLOSED' && Number(ms) >= 900 && Number(ms) < 4000, `${role}, ${r} ms`);
    } finally {
      await ctx.close();
    }
  }

  // 11. Présence du meneur pendant une opération longue (validation d'un chargement en masse de plusieurs
  //     lots, fusionnés) : un suiveur au délai court lit sans cesse ; plus longue attente relevée.
  for (const keyed of [false, true]) {
    const ctx = await newContext(name, browser);
    try {
      const a = await open(ctx);
      const b = await open(ctx);
      const key = keyed ? 'K' : null;
      await join(a, 'longue', key, ', bulkChunkDocs: 50000');
      await join(b, 'longue', key, ', sharedTimeoutMs: 2000');
      await ev(a, `await db.putMany('c', [{ id: 'x', v: 1 }]); return 1;`);
      await ev(a, `
        window.loading = (async () => {
          const l = await db.bulkLoad('masse');
          for (let k = 0; k < 40; k++) await l.add(Array.from({ length: 10000 }, (_, i) => ({ id: 'm' + String(k * 10000 + i).padStart(7, '0'), label: 'Élément ' + i, props: { a: i, b: 'x'.repeat(40) } })));
          const t = performance.now();
          await l.commit();
          return performance.now() - t;
        })();
        return 1;`);
      await ev(b, `
        window.reading = (async () => {
          let worst = 0, n = 0;
          const errors = [];
          while (!window.stopReading) {
            const t = performance.now();
            try { await db.get('c', 'x'); } catch (e) { errors.push(e.code); }
            worst = Math.max(worst, performance.now() - t); n++;
            await new Promise((r) => setTimeout(r, 50));
          }
          return Math.round(worst) + ':' + n + ':' + errors.join(',');
        })();
        return 1;`);
      const commitMs = await ev<number>(a, `return await window.loading;`);
      const r = await ev<string>(b, `window.stopReading = true; return await window.reading;`);
      report(`${name} : partagé, présence du meneur pendant une opération longue (${keyed ? 'chiffrée' : 'en clair'})`, !r.includes('CLOSED'), `validation ${Math.round(commitMs)} ms ; attente la plus longue d'une lecture du suiveur:lectures:erreurs = ${r}`);
    } finally {
      await ctx.close();
    }
  }

  // 6. Coût du passage par le meneur : 4 000 documents lus d'un coup, depuis le meneur puis un suiveur (mesuré, non borné).
  {
    const ctx = await newContext(name, browser);
    try {
      const a = await open(ctx);
      const b = await open(ctx);
      await join(a, 'cout');
      await join(b, 'cout');
      await ev(a, `const docs = Array.from({ length: 4000 }, (_, i) => ({ id: 'd' + String(i).padStart(5, '0'), label: 'Élément ' + i, props: { a: i, b: 'x'.repeat(40) }, tags: ['t1', 't2'] })); await db.putMany('c', docs); await db.flush(); return 1;`);
      const ids = `Array.from({ length: 4000 }, (_, i) => 'd' + String(i).padStart(5, '0'))`;
      const time = (p: Page) => ev<number>(p, `const ids = ${ids}; await db.getMany('c', ids); const t = performance.now(); for (let k = 0; k < 5; k++) await db.getMany('c', ids); return (performance.now() - t) / 5;`);
      const la = await time(a);
      const lb = await time(b);
      report(`${name} : partagé, getMany de 4 000 documents (ms, moyenne de 5)`, true, `meneur ${la.toFixed(1)}, suiveur ${lb.toFixed(1)}`);
      // Chargement en masse : 5 lots de 10 000 documents, depuis le meneur puis depuis un suiveur.
      const load = (p: Page, coll: string) =>
        ev<number>(p, `const t = performance.now(); const l = await db.bulkLoad(${JSON.stringify(coll)}); for (let k = 0; k < 5; k++) await l.add(Array.from({ length: 10000 }, (_, i) => ({ id: 'b' + (k * 10000 + i), label: 'Élément ' + i, props: { a: i, b: 'x'.repeat(40) } }))); await l.commit(); return performance.now() - t;`);
      const ba = await load(a, 'masseA');
      const bb = await load(b, 'masseB');
      report(`${name} : partagé, bulkLoad de 50 000 documents (ms)`, true, `meneur ${ba.toFixed(0)}, suiveur ${bb.toFixed(0)}`);
    } finally {
      await ctx.close();
    }
  }
}

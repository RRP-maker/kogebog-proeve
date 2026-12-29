// Madplan: én side med planen som gitter og alle valg øverst. Planen og valgene gemmes i Supabase (tabellen madplan, én række pr. husstand) og er ens på alle enheder.
// Med login hører planen og varerne til den viste husstand (valg 12). I «Alle husstande» viser siden en oversigt med en madplan pr. husstand (#/forslag/madplan/<id>).
// Hver dag har tre felter: hovedret, salat og tilbehør, som kan slås til og fra pr. dag eller på alle dage. Retterne vælges, så de mangler nogenlunde de samme varer.
// Fortryd og Gentag husker ændringerne, mens siden er åben. Ren logik, ingen AI.
const Madplan = (() => {
  const VALG = { // navn: [tekst, standard, mindst, højst]
    dage: ['Antal dage', 5, 1, 14],
    i_alt: ['Højst varer at købe i alt', 4, 0, 20]
  };
  let HUS = null; const SLOTS = ['hoved', 'salat', 'tilbehoer'], NAVN = { hoved: 'Hovedret', salat: 'Salat', tilbehoer: 'Tilbehør' };
  const STD = { dage: 5, i_alt: 4, plan: null }; // plan: [{ paa: { hoved, salat, tilbehoer }, hoved: id, salat: id, tilbehoer: id }]
  let ST = { ...STD }, har = new Set(), P = new Map(), gemTimer, ALLE = [], koe = Promise.resolve(), fortrydes = [], gentages = [], aaben = null, BILL = {}; // BILL: forsidebillederne
  const vaerdi = k => { const [, std, min, max] = VALG[k]; return Math.max(min, Math.min(max, Math.round(Number(ST[k])))) || (min > 0 ? std : 0); };
  const basis = new WeakMap(); // planen (ST) -> det, der stod i databasen, da den blev hentet eller sidst gemt
  // ---------- Gem uden at overskrive de andre i husstanden ----------
  // Planen er én række, som alle i husstanden skriver i. Derfor læses den altid først, kun ens egen ændring flettes ind, og den gemmes kun, hvis ingen har ændret den imens (`opdateret`).
  const kopi = x => JSON.parse(JSON.stringify(x)), ens = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const maengde = (b, m, t) => { const B = new Set(b || []), M = new Set(m || []), ud = new Set(t || []); M.forEach(x => { if (!B.has(x)) ud.add(x); }); B.forEach(x => { if (!M.has(x)) ud.delete(x); }); return [...ud]; };
  // b: udgangspunktet, m: min udgave, t: den, der står nu. Kun det, jeg har ændret fra b til m, lægges på t.
  // Dagene flettes hver for sig efter dato (uden datoer efter nummer), så to kan bytte, flytte, tilføje dage og lave en ny plan samtidig.
  function flet(b, m, t) {
    const ud = { ...t };
    for (const k of new Set([...Object.keys(b), ...Object.keys(m)])) if (!['plan', 'start', 'dage', 'koebt', 'lagt'].includes(k) && !ens(b[k], m[k])) ud[k] = m[k];
    ud.koebt = maengde(b.koebt, m.koebt, t.koebt); ud.lagt = maengde(b.lagt, m.lagt, t.lagt);
    const start = [b.start, m.start, t.start].find(x => dato(x, 0)) || null;
    const dage = (x, st) => new Map((x.plan || []).map((d, i) => [start ? isoPlus(st, i) : i, d]));
    const sM = dato(m.start, 0) ? m.start : dato(t.start, 0) ? t.start : start, sB = dato(b.start, 0) ? b.start : sM, sT = dato(t.start, 0) ? t.start : sM;
    const B = dage(b, sB), M = dage(m, sM), T = dage(t, sT), R = new Map();
    for (const k of new Set([...B.keys(), ...M.keys(), ...T.keys()])) {
      const x = B.get(k), mit = M.get(k), nu = T.get(k);
      if (!mit) { if (nu && (!x || !ens(x, nu))) R.set(k, nu); continue; } // jeg har fjernet dagen (eller aldrig haft den): kun det, en anden har lagt der, bliver
      if (!nu) { if (!x || !ens(x, mit)) R.set(k, mit); continue; } // en anden har fjernet dagen: kun min ændring bliver
      const n = kopi(nu);
      SLOTS.forEach(s => { if (x ? !ens(x[s], mit[s]) || !!x.paa[s] !== !!mit.paa[s] : mit[s]) { n[s] = mit[s]; n.paa[s] = mit.paa[s]; } });
      R.set(k, n);
    }
    let nøgler = [...R.keys()].sort((p, q) => p < q ? -1 : p > q ? 1 : 0);
    if (start && nøgler.length) { // dagene hænger sammen: et hul fyldes med en tom dag, og er der for mange, ryger de ældste ud
      const alle = Array.from({ length: afstand(nøgler[0], nøgler[nøgler.length - 1]) + 1 }, (_, i) => isoPlus(nøgler[0], i)), i0 = iDagIso();
      while (alle.length > VALG.dage[3] && alle[0] < i0) alle.shift();
      nøgler = alle.slice(0, VALG.dage[3]); ud.start = nøgler[0];
    }
    ud.plan = nøgler.map(k => R.get(k) || tomDag(STANDARDDAG)); ud.dage = ud.plan.length;
    return kopi(ud);
  }
  // En række fra databasen. Er planen tom, er det den samme tomme plan for alle: fra i dag
  const laes = d0 => { const d = { ...STD, ...d0 }; d.plan = normPlan(d.plan); if (!d.plan || !d.plan.length) d.plan = Array.from({ length: Math.min(14, Math.max(1, Number(d.dage) || STD.dage)) }, () => tomDag(STANDARDDAG)); if (!d.plan.some(x => SLOTS.some(s => x[s]))) d.start = iDagIso(); d.dage = d.plan.length; return d; };
  async function retRaekke(hus, fn, forsoeg = 0) {
    const [rk] = await api(`madplan?husstand_id=eq.${enc(hus)}&select=id,data,opdateret`), data = fn(laes(rk && rk.data)), nu = new Date().toISOString();
    const svar = rk ? await api(`madplan?id=eq.${enc(rk.id)}&opdateret=eq.${enc(rk.opdateret)}`, { method: 'PATCH', body: { data, opdateret: nu } })
      : await api('madplan?on_conflict=id', { method: 'POST', flet: 'ignorer', body: { id: 'h:' + hus, data, opdateret: nu, husstand_id: hus } });
    if (svar.length) return data;
    if (forsoeg >= 7) throw new Error('madplanen ændres hele tiden');
    await ventMs(50 + Math.random() * 200); return retRaekke(hus, fn, forsoeg + 1);
  }
  const gem = straks => { // sendes i rækkefølge. Svarer null, hvis det ikke blev gemt.
    clearTimeout(gemTimer); gemTimer = 0;
    const st = ST, hus = HUS; // st: den plan, der blev ændret, også hvis siden imens har hentet en anden
    const send = () => koe = koe.then(async () => {
      const mit = kopi(st);
      try {
        const nu = await retRaekke(hus, t => flet(basis.get(st) || {}, mit, t));
        const ny = flet(mit, kopi(st), nu), andre = !ens(ny.plan, st.plan); // det, en anden har ændret imens, kommer med på skærmen
        basis.set(st, nu); Object.assign(st, ny); if (andre && st === ST && $('#mp-plan')) tegn();
        return nu;
      } catch (e) { console.error(e); fejlbesked('Madplanen blev ikke gemt. Tjek internettet, og prøv igen.'); return null; }
    });
    if (straks) return send(); gemTimer = setTimeout(() => { gemTimer = 0; send(); }, 400);
  };
  const foer = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i]; return false; };
  // En ret hører til én slags: tilbehør, salat eller hovedret. Drikke og dessert er aldrig med. En salat kendes på ordet «salat» i navnet eller kategorien.
  const slotAf = r => /tilbehør/i.test(r.kategori || '') ? 'tilbehoer' : /drik|dessert/i.test(r.kategori || '') ? null : /salat/i.test((r.kategori || '') + ' ' + (r.titel || '')) ? 'salat' : 'hoved';
  const pool = filter => { const f = beregnForslag(F.filter(r => slotAf(r) && filter(r)), har, udenKryd());
    return [...f.kan.map(r => ({ r, mangler: [] })), ...f.naesten].map(x => ({ ...x, n: [...new Set(x.mangler)] })); }; // ét navn pr. vare (kataloget)
  // Prøv hver ret som den første. Læg derefter den ret til, der giver færrest nye varer at købe
  // (og bruger flest af dem, der allerede skal købes). Den plan med flest dage og kortest indkøbsliste vinder.
  // K0: varer, der allerede skal købes til en anden del af planen. De tæller med i grænsen.
  // En ret må mangle lige så meget, som der må købes i alt (der er ingen grænse pr. ret).
  function vaelgSaet(alle, dage, iAlt, K0 = new Set()) {
    const kand = alle.filter(x => x.mangler.length <= iAlt);
    let bedst = null;
    for (const start of kand) {
      const K = new Set([...K0, ...start.n]), valgt = [start];
      if (K.size > iAlt) continue;
      while (valgt.length < dage) {
        let ny = null, nyScore = null;
        for (const x of kand) {
          if (valgt.includes(x)) continue;
          const nye = x.n.filter(s => !K.has(s)).length;
          if (K.size + nye > iAlt) continue;
          const score = [nye, -(x.n.length - nye), x.n.length];
          if (!ny || foer(score, nyScore)) { ny = x; nyScore = score; }
        }
        if (!ny) break;
        ny.n.forEach(s => K.add(s)); valgt.push(ny);
      }
      const total = valgt.reduce((a, x) => a + x.n.length, 0);
      if (!bedst || valgt.length > bedst.valgt.length || (valgt.length === bedst.valgt.length && (K.size < bedst.K.size || (K.size === bedst.K.size && total < bedst.total)))) bedst = { valgt, K, total };
    }
    return bedst || { valgt: [], K: new Set(K0), total: 0 };
  }
  const tomDag = paa => ({ paa: { hoved: !!paa.hoved, salat: !!paa.salat, tilbehoer: !!paa.tilbehoer }, hoved: null, salat: null, tilbehoer: null });
  const STANDARDDAG = { hoved: true, salat: false, tilbehoer: false };
  // Ældre planer (før dagene fik tre felter) laves om til den nye form.
  function normPlan(p) {
    if (!p) return null;
    const liste = Array.isArray(p) ? p : (p.liste || []).map(d => ({ t: p.t || 'hoved', hoved: d.hoved, salat: d.salat }));
    return liste.map(d => { const paa = d.paa || { hoved: d.t !== 'salat', salat: d.t === 'salat' || d.t === 'begge', tilbehoer: false }; return { ...tomDag(paa), hoved: d.hoved || null, salat: d.salat || null, tilbehoer: d.tilbehoer || null }; });
  }
  const snap = f => { // f ændrer planen. Fortryd og Gentag husker ændringen, ikke hele planen, så det, andre har gjort imens, bliver stående.
    const a = kopi(ST); f(); const post = { a, b: kopi(ST), hus: HUS };
    fortrydes.push(post); if (fortrydes.length > 30) fortrydes.shift(); gentages = []; return post;
  };
  // «Fortryd» i en besked: kan trykkes, efter at man er gået til en anden side eller husstand, så den retter altid ændringens egen husstand
  async function fortrydPost(post) {
    if ($('#mp-plan') && HUS === post.hus && fortrydes[fortrydes.length - 1] === post) return H.mpFortryd();
    await koe; await retRaekke(post.hus, t => flet(post.b, post.a, t));
    if ($('#mp-plan') && HUS === post.hus) route(); else toast('Fortrudt');
  }
  const blandet = () => ST.plan.length > 1 && ST.plan.some(d => SLOTS.some(s => !!d.paa[s] !== !!ST.plan[0].paa[s]));
  function saetDage(n) {
    const pl = ST.plan;
    while (pl.length > n) pl.pop();
    while (pl.length < n) pl.push(tomDag(pl.length ? pl[pl.length - 1].paa : STANDARDDAG));
  }
  // Generer: fyld alle felter, der er slået til, med nye retter. Hvilke felter der er til, ændres ikke.
  function nyPlan() {
    const pl = ST.plan, iAlt = vaerdi('i_alt');
    let K = new Set();
    SLOTS.forEach(s => {
      const dd = pl.filter(d => d.paa[s]);
      pl.forEach(d => { if (!d.paa[s]) d[s] = null; });
      if (!dd.length) return;
      const r = vaelgSaet(pool(x => slotAf(x) === s), dd.length, iAlt, K);
      K = r.K;
      dd.forEach((d, j) => { d[s] = r.valgt[j] ? r.valgt[j].r.id : null; });
    });
  }
  const manglerTekst = x => x.mangler.length ? 'Mangler: ' + x.mangler.map(m => x.tekst[m] || m).join(', ') : 'Du har det hele';
  // Dagene har en dato, når planen er lavet med «Generer» (ST.start, fra 2.56.0). Ældre planer har kun «Dag 1», «Dag 2» …
  const KAT = { hoved: 'kat-hovedret', salat: 'kat-salat', tilbehoer: 'kat-tilbehoer' }, IKON = { hoved: 'gryde', salat: 'skaal', tilbehoer: 'broed' };
  const iDagIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const dato = (st, i) => { if (!st || !/^\d{4}-\d\d-\d\d$/.test(st)) return null; const [y, m, d] = st.split('-').map(Number); return new Date(y, m - 1, d + i); };
  const isoPlus = (iso, n) => { const d = dato(iso, n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const afstand = (fra, til) => { const t = x => { const [y, m, d] = x.split('-').map(Number); return Date.UTC(y, m - 1, d); }; return Math.round((t(til) - t(fra)) / 864e5); };
  const dagNr = (st, n) => { const s = dato(st, 0); if (!s) return -1; const [y, m, d] = iDagIso().split('-').map(Number); const i = Math.round((new Date(y, m - 1, d) - s) / 864e5); return i >= 0 && i < n ? i : -1; };
  const kortDato = d => d.toLocaleDateString('da-DK', { weekday: 'short', day: 'numeric', month: 'short' }).replace(/^(\p{L}{3})\p{L}*\.?/u, '$1');
  // Indkøbslisten: varer, som retterne mangler (navn i kataloget -> antal retter og teksterne fra opskrifterne)
  // Dage, der er gået, tæller ikke med: det, de manglede, skal ikke købes mere.
  const kommer = i => { const d = dato(ST.start, i); return !d || d >= new Date(new Date().setHours(0, 0, 0, 0)); };
  function koebListe() {
    const koeb = new Map();
    ST.plan.forEach((d, i) => kommer(i) && SLOTS.forEach(s => { const x = d.paa[s] && d[s] && P.get(d[s]); if (x) x.mangler.forEach(m => { const k = koeb.get(m) || koeb.set(m, { navn: m, antal: 0, tekster: [] }).get(m); k.antal++; k.tekster.push(x.tekst[m]); }); }));
    return koeb;
  }
  // En plads i dagkortet: retten med Byt, eller en tom plads, der åbner listen med retter
  function slotHtml(d, i, s) {
    const x = d.paa[s] && d[s] ? P.get(d[s]) : null;
    if (!x) return `<button type="button" class="mp-ret-rk tom" data-tpid="mp-tom-${s}" data-tpinst="${DAGORD[i]}" data-h="mpTom" data-v="${i}:${s}">
      <span class="thumb stiplet" aria-hidden="true">${ik('plus')}</span><span class="ret-t">${d[s] && d.paa[s] ? 'Retten findes ikke mere. Vælg en anden' : 'Vælg ' + NAVN[s].toLowerCase()}</span></button>`;
    return `<div class="mp-ret-rk" data-tpid="mp-ret-${s}" data-tpinst="${DAGORD[i]}">
      ${BILL[x.r.id] ? `<img class="thumb" src="${Billeder.url(BILL[x.r.id], true)}" alt="" loading="lazy">` : `<span class="thumb ${KAT[s]}" aria-hidden="true">${ik(IKON[s])}</span>`}
      <span class="ret-t"><small class="chip-lille ${KAT[s]}">${NAVN[s]}</small><a href="#/opskrifter/${x.r.id}" data-tpdata>${esc(x.r.titel)}</a></span>
      ${Ikoner.rund('byt', `Byt ${NAVN[s].toLowerCase()} på dag ${i + 1}`, `data-tpid="mp-udskift" data-h="mpUdskift" data-v="${i}:${s}"`)}</div>`;
  }
  const DAGORD = ['en', 'to', 'tre', 'fire', 'fem', 'seks', 'syv', 'otte', 'ni', 'ti', 'elleve', 'tolv', 'tretten', 'fjorten']; // id'er har ingen tal
  let aabenDag = null; // den dag, der er foldet ud (én ad gangen). Standard: i dag, ellers dag 1
  function dagHtml(d, i, synlige, iDag) {
    const retter = synlige.map(s => d.paa[s] && d[s] && P.get(d[s])).filter(Boolean), dt = dato(ST.start, i);
    const navne = retter.length ? retter.map(x => esc(x.r.titel)).join(' · ') : 'Ingen ret endnu', idag = i === iDag;
    const tid = retter.reduce((a, x) => Math.max(a, x.r.tid_minutter || 0), 0);
    return `<details class="kort mp-dag${idag ? ' i-dag' : ''}${iDag > i || (iDag < 0 && slut()) ? ' ovre' : ''}" name="mp-dage" data-tpid="mp-dag" data-tpinst="${DAGORD[i]}" data-dag="${i}"${i === aabenDag ? ' open' : ''}>
      <summary class="mp-dag-hoved"><span class="mp-dato" aria-hidden="true"><small>${dt ? dt.toLocaleDateString('da-DK', { weekday: 'short' }).slice(0, 3) : 'dag'}</small><b>${dt ? dt.getDate() : i + 1}</b></span><span class="mp-dag-t"><span class="mp-dag-lang">${idag ? 'I dag' : dt ? stort(dt.toLocaleDateString('da-DK', { weekday: 'long' })) : 'Dag ' + (i + 1)}</span><span class="mp-dag-kort${retter.length ? '' : ' tom'}" data-tpdata>${navne}</span>${idag || tid ? `<small class="mp-tid">${[idag && '<b>I dag</b>', tid && `${ik('ur')} ${tid} min`].filter(Boolean).join(' · ')}</small>` : ''}</span><span class="mp-ned" aria-hidden="true">${ik('frem')}</span></summary>
      ${synlige.map(s => slotHtml(d, i, s)).join('')}
      ${retter.length && ST.plan.length > 1 ? `<div class="mp-flyt" data-tpid="mp-flyt" data-tpinst="${DAGORD[i]}" role="group" aria-label="Flyt retterne til en anden dag"><small>Flyt retterne</small>${Ikoner.rund('tilbage', 'Byt med dagen før', `data-tpid="mp-flyt-foer" data-h="mpFlyt" data-v="${i}:-1"${i ? '' : ' disabled'}`)}${Ikoner.rund('frem', 'Byt med dagen efter', `data-tpid="mp-flyt-efter" data-h="mpFlyt" data-v="${i}:1"${i < ST.plan.length - 1 ? '' : ' disabled'}`)}</div>` : ''}</details>`;
  }
  const stort = t => t.charAt(0).toUpperCase() + t.slice(1);
  // Er planens sidste dag gået?
  const slut = () => { const d = dato(ST.start, ST.plan.length - 1); return !!d && d < new Date(new Date().setHours(0, 0, 0, 0)); };
  function tegn() {
    const pl = ST.plan;
    const har1 = pl.some(d => SLOTS.some(s => d[s]));
    $('#mp-alle').innerHTML = SLOTS.map(s => { const n = pl.filter(d => d.paa[s]).length; return `<button type="button" class="chip${n ? ' kat ' + KAT[s] : ''}${n && n < pl.length ? ' delvis' : ''}" data-tpid="mp-alle-${s}" data-h="mpAlle" data-v="${s}" aria-pressed="${n === pl.length}">${n ? ik('tjek') : ''}${NAVN[s]}</button>`; }).join('')
      + (blandet() ? '<span class="chip mp-blandet">Blandet</span>' : '');
    const koeb = koebListe(), mangler = [...koeb.keys()].filter(n => !(ST.koebt || []).includes(n)).length;
    const synlige = SLOTS.filter(s => pl.some(d => d.paa[s])), iDag = dagNr(ST.start, pl.length);
    if (aabenDag === null || aabenDag >= pl.length) aabenDag = iDag >= 0 ? iDag : 0;
    $('#mp-plan').innerHTML = `${synlige.length ? pl.map((d, i) => dagHtml(d, i, synlige, iDag)).join('') : '<p class="tomt">Vælg hovedret, salat eller tilbehør under «Lav en ny plan».</p>'}`;
    $('#mp-koeb').innerHTML = har1 ? `<a class="kort pr-besked mp-koeb" data-tpid="mp-koeb" href="#/indkoeb${Profil.alle() ? '/' + enc(HUS) : ''}">${ik('kurv')}<span class="pr-besked-t"><strong>Indkøb</strong><small data-tpdata>${mangler ? `${mangler} ${mangler === 1 ? 'vare mangler' : 'varer mangler'} til planen` : 'I har alt til planen'}</small></span><span class="pil" aria-hidden="true">${ik('frem')}</span></a>` : '';
    $('#mp-besked').textContent = !har1 ? 'Her er ingen retter endnu. Tryk på en dag for at vælge selv, eller lad appen finde retterne.' : slut() ? 'Planen er slut. Lav en ny nedenfor.' : '';
    $('#mp-ryd').hidden = !har1;
    document.querySelectorAll('#mp-plan details.mp-dag').forEach(e => e.addEventListener('toggle', () => { if (e.open) aabenDag = Number(e.dataset.dag); }));
  }
  // Retter, der kan komme i stedet: de samme regler som valgene (højst mangler pr. ret og i alt), og ikke en ret, der allerede er med.
  function kandidater(dag, s) {
    const d = ST.plan[dag], brugt = new Set(ST.plan.flatMap(x => SLOTS.map(sl => x[sl])).filter(Boolean));
    const K = new Set(); ST.plan.forEach((x, i) => SLOTS.forEach(sl => { const y = x[sl] && P.get(x[sl]); if (y && !(i === dag && sl === s)) y.n.forEach(v => K.add(v)); }));
    return pool(r => slotAf(r) === s).filter(x => x.mangler.length <= vaerdi('i_alt') && (!brugt.has(x.r.id) || x.r.id === d[s]))
      .map(x => ({ x, nye: x.n.filter(v => !K.has(v)).length })).filter(c => K.size + c.nye <= vaerdi('i_alt'))
      .sort((a, b) => a.nye - b.nye || a.x.n.length - b.x.n.length).map(c => c.x);
  }
  function popup(dag, s) {
    aaben = { dag, s };
    const d = ST.plan[dag], liste = kandidater(dag, s).slice(0, 12);
    ark(`<h2>${d[s] ? 'Udskift' : 'Vælg'} ${NAVN[s].toLowerCase()} · Dag ${dag + 1}</h2>
      <small>Retterne følger dine valg: højst ${vaerdi('i_alt')} varer at købe i alt.</small>
      ${liste.length && liste.length < 6 ? '<small>Vil du se flere retter? Tillad flere varer at købe under «Lav en ny plan».</small>' : ''}
      <div class="mp-valgliste">${liste.length ? liste.map(x => `<button type="button" class="kort${x.r.id === d[s] ? ' valgt' : ''}" data-tpid="mp-vaelg" data-h="mpVaelg" data-v="${x.r.id}"><strong>${esc(x.r.titel)}</strong><span>${esc(manglerTekst(x))}</span></button>`).join('')
        : '<p class="tomt">Jeg finder ingen retter, der passer. Tillad flere varer at købe under «Lav en ny plan».</p>'}</div>
      <div class="rakke">${d[s] ? '<button type="button" class="knap annuller" data-tpid="mp-fjern" data-h="mpFjern">Fjern fra dagen</button>' : ''}${Ikoner.rund('luk', 'Luk', 'data-tpid="mp-luk" data-h="lukArk"')}</div>`);
    $('.ark-bag').addEventListener('click', lukArk);
  }
  // Det, der er derhjemme, er ændret (popupvinduet): regn retterne om, og tegn planen igen. Valgte retter bliver stående.
  function hjemmeAendret() { if (!$('#mp-plan')) return; har = Hjemme.ids(); P = alleRetter(); tegn(); }
  // Alle retter, der kan stå i en plan, også dem, der ikke foreslås (skjult eller uden ingredienser), for man kan selv have lagt dem i
  const alleRetter = () => new Map(ALLE.filter(slotAf).map(r => { const x = manglerI(r, har, udenKryd()); return [r.id, { ...x, n: [...new Set(x.mangler)] }]; }));
  const TRINID = { dage: 'dage', i_alt: 'varer' }; // id'er har ingen tal eller store bogstaver
  const raekke = k => `<div class="mp-rk"><span class="tekst-m" data-tpid="mp-navn-${TRINID[k]}">${VALG[k][0]}</span>
    <div class="stepper" data-tpid="mp-trin-${TRINID[k]}" role="group" aria-label="${VALG[k][0]}">
      <button type="button" class="rund felt felt-s" data-tpid="mp-minus" data-h="mpTrin" data-v="${k}:-1" aria-label="Færre">${ik('fjern')}</button>
      <input class="felt felt-s mp-inp" data-tpid="mp-tal" data-k="${k}" type="text" inputmode="numeric" autocomplete="off" value="${vaerdi(k)}" aria-label="${VALG[k][0]}">
      <button type="button" class="rund felt felt-s" data-tpid="mp-plus" data-h="mpTrin" data-v="${k}:1" aria-label="Flere">${ik('plus')}</button></div></div>`;
  // Oversigten i «Alle husstande»: hver husstand med navn, dagene og antal varer derhjemme
  async function oversigt() {
    const id = visning, hs = Profil.viste();
    const [rk, hj, opsk] = await Promise.all([api(`madplan?husstand_id=in.(${hs.join(',')})&select=husstand_id,data`), api(`hjemme?husstand_id=in.(${hs.join(',')})&select=husstand_id`), api('opskrifter?select=id,titel')]);
    if (id !== visning) return;
    const titel = new Map(opsk.map(o => [o.id, o.titel]));
    app.innerHTML = `${Ikoner.tilbage('#/')}<h1>Madplan</h1>
      <p class="lille">Du ser alle husstande. Vælg én husstand under <a href="#/profil/husstande">Profil › Husstande</a>, eller åbn madplanen her.</p>
      ${hs.map(h => { const d = (rk.find(r => r.husstand_id === h) || {}).data || {}, plan = normPlan(d.plan) || [], n = hj.filter(x => x.husstand_id === h).length;
        const dage = plan.map((x, i) => [i, SLOTS.map(sl => x[sl] && titel.get(x[sl])).filter(Boolean)]).filter(([, t]) => t.length);
        return `<section class="kort mp-hus" data-tpid="mp-hus" data-tpinst="${h}"><h3 class="tekst-l" data-tpdata>${esc(Profil.husNavn(h))}</h3>
          ${dage.length ? `<ul class="ing">${dage.map(([i, t]) => `<li><span>Dag ${i + 1}: <span data-tpdata>${esc(t.join(', '))}</span></span></li>`).join('')}</ul>` : '<p class="lille">Ingen retter i madplanen endnu.</p>'}
          <p class="lille">${n === 1 ? '1 ingrediens' : n + ' ingredienser'} derhjemme.</p>
          <a class="knap hoved" data-tpid="mp-aabn" href="#/forslag/madplan/${enc(h)}" aria-label="Åbn madplanen for ${esc(Profil.husNavn(h))}">Åbn madplanen</a></section>`; }).join('')}`;
  }
  // Hent planen, retterne og det, der er derhjemme, for én husstand (bruges af siden og af forsiden)
  // Svaret lægges ikke selv på siden: `brug` gør det (kun Madplan-siden), og `medData` regner på det og sætter siden tilbage bagefter. Så kan et sent svar til Indkøb eller forsiden aldrig ændre den plan, man står i.
  const nuData = () => ({ HUS, ST, ALLE, BILL, F, har, P });
  const brug = d => { ({ HUS, ST, ALLE, BILL, F, har, P } = d); };
  const medData = (d, f) => { const gl = nuData(); brug(d); try { return f(); } finally { brug(gl); } };
  async function hent(hus, medBilleder = true) {
    if (gemTimer) await gem(true); // en ændring, der ikke er sendt endnu, må ikke gå tabt, når planen hentes igen
    await koe;
    const mig = Konto.aktivId(), opQ = `&or=(husstand_id.eq.${hus},ejer.eq.${mig})`;
    const [opsk, skjult, hj, rk, , bil] = await Promise.all([api(`opskrifter?select=id,titel,kategori,svaerhed,tid_minutter,ingredienser${opQ}&order=titel`), api(`skjul_forslag?husstand_id=eq.${hus}&select=opskrift_id`), api(`hjemme?select=ingrediens_id&husstand_id=eq.${hus}`),
      api(`madplan?husstand_id=eq.${hus}&select=data`), Katalog.sikr(), medBilleder ? Billeder.hentForsider() : null]);
    const ikke = new Set(skjult.map(x => x.opskrift_id)), d0 = laes(rk[0] && rk[0].data), st = kopi(d0); // «Foreslå ikke» gælder pr. husstand (2.55.1)
    basis.set(st, d0);
    const d = { HUS: hus, ST: st, ALLE: opsk, BILL: bil || {}, F: opsk.filter(r => !ikke.has(r.id)), har: new Set(hj.map(h => h.ingrediens_id)), P: new Map() };
    d.P = medData(d, alleRetter);
    return d;
  }
  // Til forsiden: ugen (dato og retter pr. dag), hvilken dag der er i dag, og hvor mange varer der mangler at blive købt
  async function status(hus) {
    return medData(await hent(hus), statusNu);
  }
  function statusNu() {
    const koeb = koebListe(), koebt = new Set((ST.koebt || []).filter(n => koeb.has(n)));
    const kort = (r, mere) => ({ id: r.id, titel: r.titel, tid: r.tid_minutter, kategori: r.kategori, bil: BILL[r.id], ...mere });
    const dage = ST.plan.map((d, i) => ({ dato: dato(ST.start, i), retter: SLOTS.filter(s => d.paa[s] && d[s] && P.get(d[s])).map(s => kort(P.get(d[s]).r, { hoved: s === 'hoved' })) }));
    // Et forslag til en dag uden ret: den hovedret, der mangler færrest varer. Skifter fra dag til dag blandt de fem bedste, og retter i planen er ikke med.
    const iPlan = new Set(ST.plan.flatMap(d => SLOTS.map(s => d[s]))), top = pool(r => slotAf(r) === 'hoved' && !iPlan.has(r.id)).sort((a, b) => a.n.length - b.n.length).slice(0, 5), f = top[Math.floor(Date.now() / 864e5) % (top.length || 1)];
    return { dage, iDag: dagNr(ST.start, ST.plan.length), planlagt: dage.filter(d => d.retter.length).length, mangler: koeb.size - koebt.size, forslag: f ? kort(f.r, { mangler: f.n.length }) : null };
  }
  // «Læg i madplanen» på en opskrift: vælg en dag fra i dag og frem. Kan kun bruges i opskriftens egen husstand, for ellers kan de andre ikke se retten.
  const kanLaegges = r => !!slotAf(r) && !!r.husstand_id && Profil.viste().includes(r.husstand_id);
  let laeg = null; // { r, hus, mangler }
  // Gør planen klar til, at en ret kan lægges på en dato: en plan uden datoer begynder i dag, en, der er slut, afløses af en ny, og dage, der er gået, ryger ud, når der ikke er plads (højst 14 dage)
  function klarTil(d, iso) {
    const i = iDagIso(), tom = !d.plan || !d.plan.some(x => SLOTS.some(s => x[s]));
    if (tom || (dato(d.start, 0) && isoPlus(d.start, d.plan.length - 1) < i)) Object.assign(d, { plan: Array.from({ length: vaerdi('dage') }, () => tomDag(STANDARDDAG)), start: i, koebt: [], lagt: [] });
    else if (!dato(d.start, 0)) d.start = i;
    if (iso) {
      while (afstand(d.start, iso) >= VALG.dage[3] && d.start < i) { d.plan.shift(); d.start = isoPlus(d.start, 1); }
      while (d.plan.length <= afstand(d.start, iso)) d.plan.push(tomDag(STANDARDDAG));
    }
    d.dage = d.plan.length; return d;
  }
  const afkryds = (d, varer) => { const v = new Set(varer); d.koebt = (d.koebt || []).filter(n => !v.has(n)); d.lagt = (d.lagt || []).filter(n => !v.has(n)); }; // en ny ret mangler varen: den skal købes igen
  async function laegArk(r) {
    const id = visning;
    const data = await hent(r.husstand_id, false);
    if (id !== visning) return;
    medData(data, () => visLaegArk(r));
  }
  function visLaegArk(r) {
    const slutNu = slut(), s = slotAf(r), d = klarTil(kopi(ST)), i0 = iDagIso(), nu = Math.max(0, afstand(d.start, i0)), n = Math.min(VALG.dage[3], Math.max(1, d.plan.length - nu + 1));
    laeg = { r, hus: r.husstand_id, mangler: (P.get(r.id) || { mangler: [] }).mangler };
    const a = ark(`<h2>Læg i madplanen</h2><p class="lille" data-tpdata>${esc(r.titel)}</p>
      ${slutNu ? '<p class="lille">Den gamle plan er slut, så der begyndes på en ny.</p>' : ''}
      <div class="mp-valgliste mp-laeg-liste">${Array.from({ length: n }, (_, j) => { const iso = isoPlus(i0, j), dag = d.plan[nu + j], x = dag && dag.paa[s] && dag[s] ? P.get(dag[s]) : null, igen = x && x.r.id === r.id;
        return `<button type="button" class="kort${igen ? ' valgt' : ''}" data-tpid="mp-laeg-dag" data-h="mpLaeg" data-v="${iso}"><strong>${j ? stort(dato(iso, 0).toLocaleDateString('da-DK', { weekday: 'long', day: 'numeric', month: 'short' })) : 'I dag'}</strong><span${x ? ' data-tpdata' : ''}>${igen ? 'Står her allerede' : x ? 'Erstatter ' + esc(x.r.titel) : 'Ingen ' + NAVN[s].toLowerCase()}</span></button>`; }).join('')}</div>
      <div class="rakke">${Ikoner.rund('luk', 'Luk', 'data-tpid="mp-luk" data-h="lukArk"')}</div>`);
    $('.ark-bag', a).addEventListener('click', lukArk);
  }
  Object.assign(H, {
    laegIPlan() { return laegArk(S.r); },
    async mpLaeg(el) {
      const { r, hus, mangler } = laeg, iso = el.dataset.v, s = slotAf(r); let a = null, stod = false;
      lukArk();
      const b = await retRaekke(hus, t => { a = kopi(t); const d = klarTil(kopi(t), iso), x = d.plan[afstand(d.start, iso)]; stod = !!x.paa[s] && x[s] === r.id; if (stod) return t; x.paa[s] = true; x[s] = r.id; afkryds(d, mangler); return d; });
      if (stod) return toast('Retten står der allerede.');
      toast(`Lagt i madplanen ${iso === iDagIso() ? 'i dag' : dato(iso, 0).toLocaleDateString('da-DK', { weekday: 'long' })}`, { fortryd: () => fortrydPost({ a, b, hus }) });
    }
  });
  // Til Indkøb (indkoeb.js): det, planen mangler, med mængderne fra hver ret: [{ navn, id, retter, tekster, maengder: [{ m, e }], koebt }]
  async function koebFor(hus) {
    return medData(await hent(hus, false), koebNu);
  }
  function koebNu() {
    const ud = new Map(), koebt = new Set(ST.koebt || []), lagt = new Set(ST.lagt || []), uk = udenKryd();
    ST.plan.forEach((d, i) => kommer(i) && SLOTS.forEach(s => { const x = d.paa[s] && d[s] && P.get(d[s]); if (!x) return;
      const med = new Set();
      for (const i of ingAf(x.r)) { const kr = Katalog.kravAf(i, har); for (const g of kr) {
        if (g.ok || !x.mangler.includes(g.navn) || (uk && g.kryd)) continue;
        const v = ud.get(g.navn) || ud.set(g.navn, { navn: g.navn, id: Katalog.varerAf(i).length ? g.k.split('|')[0] : null, retter: [], tekster: [], maengder: [], koebt: koebt.has(g.navn), lagt: lagt.has(g.navn) }).get(g.navn);
        if (!med.has(g.navn)) { med.add(g.navn); if (!v.retter.includes(x.r.titel)) v.retter.push(x.r.titel); v.tekster.push(x.tekst[g.navn]); }
        if (kr.length === 1) v.maengder.push({ m: i.m, e: i.e }); // «salt og peber»: mængden hører ikke til én af dem
      } }
    }));
    return [...ud.values()].filter(v => !(v.koebt && v.lagt)); // lagt: ryddet af listen med «Læg det købte på plads», selv om varen ikke kan stå derhjemme
  }
  // Kryds varer af eller fjern krydset. lagtTil og lagtFra: varer, der er lagt på plads, men ikke findes i kataloget.
  const saetKoebt = (hus, til, fra, lagtTil = [], lagtFra = []) => retRaekke(hus, t => {
    const ret = (l, ind, ud) => { const k = new Set(l || []); ind.forEach(n => k.add(n)); ud.forEach(n => k.delete(n)); return [...k]; };
    return { ...t, koebt: ret(t.koebt, til, fra), lagt: ret(t.lagt, lagtTil, lagtFra) };
  });
  async function side(hid) {
    const id = visning;
    henter();
    await Profil.klar;
    let hus = null;
    if (Konto.aktivId()) {
      const hs = Profil.viste();
      if (!hs.length) { app.innerHTML = `${Ikoner.tilbage('#/')}<h1>Madplan</h1><p class="tomt">Madplan, varer og indkøb hører til en husstand. Du er ikke med i en husstand endnu.</p><a class="knap hoved" href="#/profil/husstande">${ik('hus')} Husstande</a>`; return; }
      if (hid && !hs.includes(hid)) { location.replace('#/forslag/madplan'); return; }
      if (!hid && Profil.alle()) return oversigt();
      hus = hid || hs[0];
    }
    Profil.saetArbejdsHus(hus); Hjemme.saetHus(hus);
    const data = await hent(hus);
    if (id !== visning) return;
    brug(data);
    fortrydes = []; gentages = []; aabenDag = null;
    app.innerHTML = `<div class="topr">${Ikoner.tilbage(hid && Profil.alle() ? '#/forslag/madplan' : '#/')}<div class="topr-h" data-tpid="mp-knapper">${Ikoner.rund('fortryd', 'Fortryd', 'data-tpid="mp-fortryd" data-h="mpFortryd"')}${Ikoner.rund('gentag', 'Gentag', 'data-tpid="mp-gentag" data-h="mpGentag"')}</div></div>
      <h1>Madplan</h1>
      ${HUS && Profil.flere() ? `<a class="knap mp-hus-pille" data-tpid="mp-husnavn" href="#/profil/husstande" aria-label="Husstand: ${esc(Profil.husNavn(HUS))}. Skift under Husstande">${ik('hus')}<span data-tpdata>${esc(Profil.husNavn(HUS))}</span>${ik('frem')}</a>` : ''}
      <p class="tekst" id="mp-besked" data-tpid="mp-besked"></p>
      <div id="mp-plan"></div>
      <div id="mp-koeb"></div>
      <button type="button" class="knap mp-bred" data-tpid="mp-hjemme" data-h="mpHjemme">${ik('hus')} Det har jeg derhjemme</button>
      <details class="kort mp-indst" data-tpid="mp-indst"${ST.plan.some(d => SLOTS.some(s => d[s])) && !slut() ? '' : ' open'}><summary class="mp-dag-hoved">${ik('gnist')}<span class="mp-dag-t"><strong>Lav en ny plan</strong><small>Appen finder retter, der deler varer</small></span><span class="mp-ned" aria-hidden="true">${ik('frem')}</span></summary>
        <div class="mp-valg" data-tpid="mp-valg">${Object.keys(VALG).map(raekke).join('')}</div>
        <p class="lille mp-med">Med hver dag:</p>
        <div class="chips mp-alle" id="mp-alle" data-tpid="bjaelke-madplan"></div>
        <button type="button" class="knap hoved mp-bred" data-tpid="mp-generer" data-h="mpGenerer">Find retter fra i dag</button>
        <button type="button" class="knap slet mp-bred" id="mp-ryd" data-tpid="mp-ryd" data-h="mpRyd" hidden>${ik('slet')} Ryd madplan</button>
      </details>`;
    tegn();
    Hjaelper.side([
      { tekst: 'Her er dagene. Tryk på en dag for at se retterne, bytte en ret eller flytte den.', maal: 'mp-dag', bev: 'skridt', valgfri: true },
      { tekst: 'Her er indkøbslisten til planen.', maal: 'mp-koeb', bev: 'hop', valgfri: true },
      { tekst: 'Skriv her, hvad du har derhjemme. Så vælger jeg retter, du næsten kan lave.', maal: 'mp-hjemme', bev: 'skridt' },
      { tekst: 'Vil du have en ny plan? Tryk her, så finder jeg retterne.', maal: 'mp-indst', bev: 'salto' }]);
  }
  const saet = (k, v) => {
    const ny = Math.max(VALG[k][2], Math.min(VALG[k][3], Math.round(Number(v)) || 0));
    if (k === 'dage' && ny !== ST.plan.length) snap(() => { ST.dage = ny; saetDage(ny); });
    else ST[k] = ny;
    const inp = $(`.mp-inp[data-k="${k}"]`); if (inp) inp.value = vaerdi(k);
    gem(); tegn();
  };
  const goer = f => { const p = snap(f); gem(true); tegn(); return p; }; // en ændring af planen, som kan fortrydes
  const flyt = (fra, til, tom, tilbage) => { if (!fra.length) return toast(tom); const p = fra.pop(); til.push(p); Object.assign(ST, tilbage ? flet(p.b, p.a, kopi(ST)) : flet(p.a, p.b, kopi(ST))); ST.dage = ST.plan.length; const inp = $('.mp-inp[data-k="dage"]'); if (inp) inp.value = vaerdi('dage'); gem(true); tegn(); };
  const fyldTomme = (s) => ST.plan.forEach((d, i) => { if (d.paa[s] && !d[s]) { const k = kandidater(i, s)[0]; if (k) { d[s] = k.r.id; afkryds(ST, k.mangler); } } });
  Object.assign(H, {
    mpFortryd() { flyt(fortrydes, gentages, 'Der er ikke noget at fortryde.', true); },
    mpGentag() { flyt(gentages, fortrydes, 'Der er ikke noget at gentage.'); },
    mpRyd() { if (!ST.plan.some(d => SLOTS.some(s => d[s]))) return toast('Madplanen er allerede tom.'); const p = goer(() => { ST.plan.forEach(d => SLOTS.forEach(s => { d[s] = null; })); ST.koebt = []; ST.lagt = []; ST.start = iDagIso(); }); window.scrollTo(0, 0); toast('Madplanen er ryddet', { fortryd: () => fortrydPost(p) }); },
    mpGenerer() { const p = goer(() => { nyPlan(); ST.start = iDagIso(); ST.koebt = []; ST.lagt = []; aabenDag = 0; }); const n = ST.plan.filter(d => SLOTS.some(s => d[s])).length; window.scrollTo(0, 0); toast(n ? 'Ny madplan lavet fra i dag' : 'Jeg fandt ingen retter. Tillad flere varer at købe.', { fortryd: () => fortrydPost(p) }); },
    mpTom(el) { const [i, s] = el.dataset.v.split(':'); popup(Number(i), s); },
    mpFlyt(el) { // byt retterne på to nabodage
      const [i, d] = el.dataset.v.split(':').map(Number), til = i + d; if (!ST.plan[til]) return;
      goer(() => { [ST.plan[i], ST.plan[til]] = [ST.plan[til], ST.plan[i]]; aabenDag = til; });
      const k = $(`#mp-plan [data-dag="${til}"] [data-h=mpFlyt][data-v="${til}:${d}"]:not(:disabled)`) || $(`#mp-plan [data-dag="${til}"] summary`); if (k) k.focus({ preventScroll: true });
    },
    mpTrin(el) { const [k, d] = el.dataset.v.split(':'); saet(k, vaerdi(k) + Number(d)); },
    mpAlle(el) { // slå et felt til eller fra på alle dage. Når det slås til, får de tomme felter en ret.
      const s = el.dataset.v, til = !ST.plan.every(d => d.paa[s]);
      goer(() => { ST.plan.forEach(d => { d.paa[s] = til; if (!til) d[s] = null; }); if (til) fyldTomme(s); });
    },
    mpUdskift(el) { const [i, s] = el.dataset.v.split(':'); popup(Number(i), s); },
    mpVaelg(el) { const d = ST.plan[aaben.dag], s = aaben.s; lukArk(); goer(() => { d.paa[s] = true; d[s] = el.dataset.v; afkryds(ST, (P.get(el.dataset.v) || { mangler: [] }).mangler); }); },
    async mpHjemme() { // ingredienserne derhjemme i et popupvindue. Ændringer slår igennem i planen med det samme.
      const d = ark(`<div class="mangler-top"><h2>Ingredienser</h2><button type="button" class="knap slet felt felt-s" data-tpid="mp-ryd-ingredienser" data-h="mpRydHjemme">Ryd ingredienser</button></div>
        <label class="skift" data-tpid="uden-krydderier"><input type="checkbox" id="udenkryd" ${udenKryd() ? 'checked' : ''}> <span>Ignorér krydderier</span></label>
        <div id="hj-boks" data-tpid="hj-boks"></div>
        <div class="rakke"><button type="button" class="knap" data-h="ingOversigt">${ik('tag')} Se alle ingredienser</button>${Ikoner.rund('luk', 'Luk', 'data-tpid="mp-luk" data-h="lukArk"')}</div>`);
      $('.ark-bag', d).addEventListener('click', lukArk);
      await Hjemme.vis($('#hj-boks', d), hjemmeAendret);
    },
    async mpRydHjemme() { // bekræft-vinduet afløser popuppen, så den åbnes igen bagefter
      const ja = await bekraeft('Vil du fjerne alle ingredienser fra listen? Du kan fortryde lige bagefter.', 'Ryd');
      await H.mpHjemme();
      if (ja) await Hjemme.ryd();
    },
    mpFjern() { const d = ST.plan[aaben.dag], s = aaben.s; lukArk(); goer(() => { d[s] = null; d.paa[s] = false; }); } // pladsen er slået fra på den dag, så «Generer» ikke fylder den igen
  });
  document.addEventListener('change', e => { if (e.target.classList && e.target.classList.contains('mp-inp')) saet(e.target.dataset.k, e.target.value); });
  return { side, hjemmeAendret, status, koebListe: koebFor, saetKoebt, kanLaegges };
})();

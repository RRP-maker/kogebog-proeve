// Indkøb (#/indkoeb): husstandens indkøbsliste på sin egen side, lavet til at stå med i butikken.
// To slags varer: det, madplanen mangler (regnes ud, med mængder lagt sammen, krydses af i madplanens `koebt`), og varer, man selv skriver (tabellen `indkob`, én række pr. vare).
// Alt hører til en husstand og hentes igen, når siden kommer frem, så to kan handle sammen. Uden net krydses der stadig af: ændringen venter i hukommelsen og sendes, når nettet er tilbage.
const Indkoeb = (() => {
  let HUS = null, plan = [], egne = [], hentet = 0, sender = Promise.resolve();
  const venter = new Map(); // nøgle -> funktion, der sender ændringen (kun den nyeste pr. vare)

  // ---------- Mængder lagt sammen: 500 g + 1 kg = 1,5 kg. Enheder, der ikke kan regnes om, står ved siden af hinanden («2 dl + 1 spsk»). ----------
  const FAM = { g: ['g', 1], kg: ['g', 1000], ml: ['ml', 1], cl: ['ml', 10], dl: ['ml', 100], l: ['ml', 1000] };
  const ENS = { 'dåser': 'dåse', pakke: 'pk', pakker: 'pk', skiver: 'skive', poser: 'pose', bakker: 'bakke', ruller: 'rulle', stilke: 'stilk', 'stængler': 'stængel', kopper: 'kop', stk: '' };
  function laegSammen(maengder) { // [{ m, e }] -> [{ m, e }] med én pr. enhed
    const sum = new Map();
    for (const { m, e } of maengder) {
      if (!(m > 0)) continue;
      const r = String(e || '').toLowerCase().replace(/\.$/, '').trim(), f = FAM[r], k = f ? f[0] : r in ENS ? ENS[r] : r;
      sum.set(k, (sum.get(k) || 0) + m * (f ? f[1] : 1));
    }
    return [...sum].map(([e, m]) => e === 'g' && m >= 1000 ? { m: m / 1000, e: 'kg' } : e === 'ml' ? m >= 1000 ? { m: m / 1000, e: 'l' } : m >= 100 ? { m: m / 100, e: 'dl' } : { m, e } : { m, e });
  }
  const FLERE = { 'dåse': 'dåser', pose: 'poser', bakke: 'bakker', skive: 'skiver', rulle: 'ruller', stilk: 'stilke', 'stængel': 'stængler', kop: 'kopper' };
  const mgdTekst = l => l.map(x => `${visTal(x.m)} ${x.e ? (x.m > 1 && FLERE[x.e]) || x.e : 'stk'}`).join(' + ');

  // ---------- Hent ----------
  async function hent(hus, kunHvis = () => true) { // kunHvis: tjekkes, når svaret er kommet, så et gammelt svar ikke sletter det, man trykkede på imens
    const [p, e] = await Promise.all([Madplan.koebListe(hus), api(`indkob?husstand_id=eq.${enc(hus)}&select=*&order=oprettet`)]);
    hentet = Date.now();
    if (!kunHvis()) return false;
    HUS = hus; plan = p; egne = e; return true;
  }
  // Til forsiden: hvor mange varer der mangler at blive købt (madplanens og de egne)
  const antal = async (hus, st) => (st ? st.mangler : 0) + (await api(`indkob?husstand_id=eq.${enc(hus)}&krydset=is.false&select=id`)).length;

  // Listen, som den vises: { noegle, navn, under, kat, orden, koebt, id (varen i kataloget), maengder, egen }
  function varer() {
    const ud = plan.map(p => { const m = laegSammen(p.maengder), k = Katalog.kategoriAf(p.id);
      return { noegle: 'p:' + p.navn, navn: visMangler(p.navn, p.tekster), under: [mgdTekst(m), p.retter.join(', ')].filter(Boolean).join(' · '), ...k, koebt: p.koebt, id: p.id, m, vare: p.navn }; });
    for (const r of egne) {
      const x = parseIng(r.tekst), l = Katalog.laes(x.n), id = l.udfald === 'kendt' && l.varer.length === 1 ? l.varer[0].id : null;
      ud.push({ noegle: 'e:' + r.id, navn: r.tekst, under: '', ...Katalog.kategoriAf(id), koebt: r.krydset, id, m: laegSammen([x]), egen: r.id });
    }
    return ud;
  }
  function grupper() {
    const g = new Map();
    for (const v of varer()) { if (!g.has(v.kat)) g.set(v.kat, { navn: v.kat, orden: v.orden, varer: [] }); g.get(v.kat).varer.push(v); }
    return [...g.values()].sort((a, b) => a.orden - b.orden || a.navn.localeCompare(b.navn, 'da')).map(x => ({ ...x, varer: x.varer.sort((a, b) => a.navn.localeCompare(b.navn, 'da')) }));
  }

  // ---------- Siden ----------
  const raekke = v => `<li class="ik-rk"><button type="button" role="checkbox" class="mp-kob" data-tpid="ik-vare" data-h="ikKryds" data-v="${esc(v.noegle)}" aria-checked="${v.koebt}"><span class="mp-tjek" aria-hidden="true">${ik('tjek')}</span><span class="ik-t"><span data-tpdata>${esc(v.navn)}</span>${v.under ? `<small data-tpdata>${esc(v.under)}</small>` : ''}</span></button>${
    v.egen ? `<button type="button" class="ik-fjern" data-tpid="ik-fjern" data-h="ikFjern" data-v="${esc(v.egen)}" aria-label="Fjern ${esc(v.navn)} fra listen" title="Fjern">${ik('luk')}</button>` : ''}</li>`;
  const status = () => {
    const l = varer(), n = l.filter(v => v.koebt).length, el = $('#ik-status'), f = $('#ik-faerdig');
    if (el) el.textContent = venter.size ? 'Ingen forbindelse. Det, du har krydset af, sendes, når nettet er tilbage.' : !l.length ? '' : n === l.length ? 'Alt er krydset af.' : n ? `${n} af ${l.length} er krydset af` : `${l.length} ${l.length === 1 ? 'vare' : 'varer'}`;
    if (f) f.hidden = !n;
    const d = $('#ik-del'); if (d) d.hidden = n === l.length;
  };
  function tegn() {
    const el = $('#ik-liste'); if (!el) return;
    const g = grupper();
    el.innerHTML = g.length ? g.map(x => `<section class="kort ik-grp" data-tpid="ik-gruppe" aria-label="${esc(x.navn)}"><h2 data-tpdata>${esc(x.navn)}</h2><ul class="mp-indkoeb">${x.varer.map(raekke).join('')}</ul></section>`).join('')
      : `<p class="tomt">Listen er tom. Skriv en vare ovenfor, eller lav en madplan, så kommer det, I mangler, selv med.</p><a class="knap" data-tpid="ik-madplan" href="#/forslag/madplan">${ik('kalender')} Til madplanen</a>`;
    status();
  }
  async function side(hid) {
    const id = visning;
    henter();
    await Profil.klar;
    const hs = Profil.viste();
    if (!hs.length) { app.innerHTML = `${Ikoner.tilbage('#/')}<h1>Indkøb</h1><p class="tomt">Indkøbslisten hører til en husstand. Du er ikke med i en husstand endnu.</p><a class="knap hoved" href="#/profil/husstande">${ik('hus')} Husstande</a>`; return; }
    if (hid && !hs.includes(hid)) { location.replace('#/indkoeb'); return; }
    if (!hid && Profil.alle()) {
      app.innerHTML = `${Ikoner.tilbage('#/')}<h1>Indkøb</h1><p class="lille">Hvilken husstand handler du til?</p>
        <div class="kort pr-rk-liste indl" data-tpid="ik-huse">${hs.map(h => `<a class="pr-rk" href="#/indkoeb/${enc(h)}">${ik('hus')}<span class="pr-rk-t"><span data-tpdata>${esc(Profil.husNavn(h))}</span></span><span class="pil" aria-hidden="true">${ik('frem')}</span></a>`).join('')}</div>`;
      return;
    }
    const hus = hid || hs[0];
    Profil.saetArbejdsHus(hus);
    await hent(hus);
    if (id !== visning) return;
    app.innerHTML = `<div class="topr">${Ikoner.tilbage(hid && Profil.alle() ? '#/indkoeb' : '#/')}<div class="topr-h">${Ikoner.rund('send', 'Del listen', 'id="ik-del" data-tpid="ik-del" data-h="ikDel"')}</div></div>
      <h1>Indkøb</h1>
      ${Profil.flere() ? `<p class="lille mp-husnavn" data-tpid="ik-husnavn"><span data-tpdata>${esc(Profil.husNavn(hus))}</span></p>` : ''}
      <form id="ik-ny" class="soegblok ik-ny" data-tpid="ik-ny" novalidate>${ik('kurv')}<input id="ik-inp" type="text" autocomplete="off" enterkeyhint="done" maxlength="120" placeholder="Tilføj en vare" aria-label="Tilføj en vare, fx 1 l mælk"><button type="submit" class="knap mini" data-tpid="ik-tilfoej">Tilføj</button></form>
      <p class="lille" id="ik-status" role="status" data-tpid="ik-status" data-tpdata></p>
      <div id="ik-liste"></div>
      <div id="ik-faerdig" data-tpid="ik-faerdig" hidden><button type="button" class="knap gem mp-bred" data-tpid="ik-paaplads" data-h="ikFaerdig">${ik('hus')} Læg det købte på plads</button><p class="lille">Så ryger varerne af listen og over i «Det har jeg derhjemme».</p></div>`;
    tegn();
    $('#ik-ny').addEventListener('submit', e => { e.preventDefault(); tilfoej(); });
    Hjaelper.side([
      { tekst: 'Her er alt, I mangler til madplanen. Varerne står i samme slags grupper som i butikken.', maal: 'ik-gruppe', bev: 'skridt', valgfri: true },
      { tekst: 'Mangler I andet, fx køkkenrulle? Skriv det her.', maal: 'ik-ny', bev: 'salto' },
      { tekst: 'Tryk på en vare, når den ligger i kurven. Alle i husstanden ser det.', maal: 'ik-vare', bev: 'hop', valgfri: true },
      { tekst: 'Er I færdige? Tryk her, så husker jeg, at I har varerne derhjemme.', maal: 'ik-paaplads', bev: 'dans', valgfri: true }]);
  }

  // ---------- Ændringer ----------
  // Sendes én ad gangen og i rækkefølge. Fejler det uden net, venter ændringen og prøves igen.
  let nr = 0; const nyeste = new Map(); // vare -> nummeret på den sidste ændring. Trykker man to gange, gælder kun det sidste tryk, også når nettet driller.
  function send(noegle, fn) {
    const mit = ++nr; nyeste.set(noegle, mit); venter.delete(noegle);
    const igen = async () => {
      if (nyeste.get(noegle) !== mit) return;
      try { await fn(); } catch (e) { console.error(e); if (nyeste.get(noegle) !== mit) return; if (!ingenNet(e)) { fejlbesked('Det blev ikke gemt. Prøv igen.'); hentIgen(true); return; } venter.set(noegle, fn); status(); }
    };
    return sender = sender.then(igen);
  }
  const proevIgen = () => { const l = [...venter]; if (!l.length) return; l.forEach(([k, f]) => send(k, f)); sender.then(() => { status(); if (!venter.size) hentIgen(true); }); };
  addEventListener('online', proevIgen);
  async function hentIgen(tving) { // en anden i husstanden kan have krydset af. Ikke, mens noget sendes eller venter.
    if (document.body.dataset.side !== 'indkoeb' || document.hidden || !HUS || !$('#ik-liste') || venter.size || (!tving && Date.now() - hentet < 10000)) return;
    const id = visning, foer = JSON.stringify(varer()); let n = 0, ny = false;
    try { await sender; n = nr; ny = await hent(HUS, () => id === visning && n === nr); } catch (e) { console.error(e); return; }
    if (ny && !venter.size && JSON.stringify(varer()) !== foer) tegn();
  }
  document.addEventListener('visibilitychange', () => { proevIgen(); hentIgen(); });
  setInterval(() => { proevIgen(); hentIgen(); }, 15000);

  async function tilfoej() {
    const inp = $('#ik-inp'), tekst = inp.value.replace(/\s+/g, ' ').trim();
    if (!tekst) { inp.focus(); return; }
    if (egne.some(r => !r.krydset && r.tekst.toLowerCase() === tekst.toLowerCase())) { toast(`«${tekst}» står allerede på listen.`); inp.value = ''; return; }
    inp.value = ''; inp.focus(); nr++; // nr: et svar, der er på vej fra før, må ikke fjerne varen igen
    try { const [ny] = await api('indkob', { method: 'POST', body: { tekst, husstand_id: HUS } }); nr++; if (!egne.some(r => r.id === ny.id)) egne.push(ny); tegn(); }
    catch (e) { console.error(e); if (!inp.value) inp.value = tekst; fejlbesked(`«${tekst}» blev ikke gemt. Tjek internettet, og prøv igen.`); }
  }
  function saetKoebt(v, paa) { // i hukommelsen med det samme, og så til databasen
    const hus = HUS;
    if (v.egen) { const r = egne.find(x => x.id === v.egen); if (r) r.krydset = paa; return send(v.noegle, () => api(`indkob?id=eq.${enc(v.egen)}&husstand_id=eq.${enc(hus)}`, { method: 'PATCH', body: { krydset: paa } })); }
    const p = plan.find(x => x.navn === v.vare); if (p) p.koebt = paa;
    return send(v.noegle, () => Madplan.saetKoebt(hus, paa ? [v.vare] : [], paa ? [] : [v.vare]));
  }
  // Fra en opskrift: de varer, husstanden mangler, som linjer til listen («500 g hakket oksekød»), med de valgte portioner
  const sat = new Map(); // opskrift -> rækkerne, der blev sat på fra den, mens appen har været åben
  const kanTilfoeje = r => !!r.husstand_id && Profil.viste().includes(r.husstand_id);
  const fraOpskrift = (r, har, faktor = 1) => [...new Set(ingAf(r).filter(i => !erBasis(simpel(String(i.n).toLowerCase())) && !(har && Katalog.opfyldt(i, har))).map(i => visIng({ ...Katalog.medNavn(i), f: '' }, faktor)))];
  Object.assign(H, {
    async opskKoeb(el) {
      const r = S.r, hus = r.husstand_id, linjer = fraOpskrift(r, S.har, S.port / (r.portioner || S.port));
      el.disabled = true;
      try {
        const se = { handling: ['Se listen', () => { location.hash = Profil.alle() ? '#/indkoeb/' + hus : '#/indkoeb'; }] };
        if ((await Madplan.koebListe(hus)).some(p => p.retter.includes(r.titel))) return toast(S.port === r.portioner || !r.portioner ? 'Varerne står der allerede, for retten er i madplanen.' : `Retten er i madplanen, så varerne står der allerede, men til ${r.portioner} portioner.`, se);
        const gl = await api(`indkob?husstand_id=eq.${enc(hus)}&krydset=is.false&select=*`), foer = gl.filter(x => (sat.get(r.id) || []).includes(x.id)); // sat på før med andre portioner: de linjer afløses
        const staar = new Set(gl.filter(x => !foer.includes(x)).map(x => x.tekst.toLowerCase())), nye = linjer.filter(t => !staar.has(t.toLowerCase()));
        if (!nye.length || (foer.length && nye.every(t => foer.some(x => x.tekst === t)))) return toast('Varerne står allerede på listen.', se);
        const lagt = await api('indkob', { method: 'POST', body: nye.map(tekst => ({ tekst, husstand_id: hus })) }), slet = l => api(`indkob?id=in.(${l.map(x => enc(x.id)).join(',')})`, { method: 'DELETE' });
        if (foer.length) await slet(foer);
        sat.set(r.id, lagt.map(x => x.id));
        toast(`${lagt.length} ${lagt.length === 1 ? 'vare' : 'varer'} sat på indkøb${foer.length ? ' med de nye mængder' : ''}`, { fortryd: async () => { await slet(lagt); sat.delete(r.id); if (foer.length) sat.set(r.id, (await api('indkob', { method: 'POST', body: foer.map(x => ({ tekst: x.tekst, husstand_id: hus })) })).map(x => x.id)); toast('Fortrudt'); } });
      } finally { el.disabled = false; }
    },
    ikKryds(el) {
      const v = varer().find(x => x.noegle === el.dataset.v); if (!v) return;
      const paa = !v.koebt;
      el.setAttribute('aria-checked', paa); saetKoebt(v, paa); status();
    },
    async ikFjern(el) {
      const r = egne.find(x => x.id === el.dataset.v); if (!r) return;
      await api(`indkob?id=eq.${enc(r.id)}`, { method: 'DELETE' });
      nr++; egne = egne.filter(x => x.id !== r.id); tegn();
      toast(`${r.tekst} er fjernet`, { fortryd: async () => { const [ny] = await api('indkob', { method: 'POST', body: { tekst: r.tekst, krydset: r.krydset, husstand_id: r.husstand_id } }); if (HUS === r.husstand_id && $('#ik-liste')) { nr++; egne.push(ny); tegn(); } } });
    },
    async ikDel() {
      const tekst = 'Indkøb\n' + grupper().map(g => ({ ...g, varer: g.varer.filter(v => !v.koebt) })).filter(g => g.varer.length)
        .map(g => `\n${g.navn}\n${g.varer.map(v => `- ${v.navn}${!v.egen && v.m.length ? ' (' + mgdTekst(v.m) + ')' : ''}`).join('\n')}`).join('\n');
      if (navigator.share) { try { await navigator.share({ title: 'Indkøb', text: tekst }); return; } catch (e) { if (e.name === 'AbortError') return; } }
      if (await kopier(tekst)) toast('Listen er kopieret'); else fejlbesked('Listen kunne ikke deles. Prøv igen.');
    },
    async ikFaerdig(el) { // de købte varer over i «Det har jeg derhjemme» og af listen. Kan fortrydes.
      if (venter.size) return toast('Vent, til der er forbindelse igen.');
      el.disabled = true;
      try {
        await sender;
        const hus = HUS, koebt = varer().filter(v => v.koebt), egneV = koebt.filter(v => v.egen).map(v => egne.find(r => r.id === v.egen)), planV = koebt.filter(v => !v.egen).map(v => v.vare);
        const har = new Set((await api(`hjemme?husstand_id=eq.${enc(hus)}&select=ingrediens_id`)).map(h => h.ingrediens_id)), nye = [];
        for (const v of koebt) if (v.id && !har.has(v.id)) { har.add(v.id); const en = v.m.length === 1 ? v.m[0] : null; nye.push({ ingrediens_id: v.id, husstand_id: hus, maengde: en ? Math.round(en.m * 1000) / 1000 : null, enhed: (en && en.e) || 'stk' }); }
        const lagt = nye.length ? await api('hjemme', { method: 'POST', body: nye }) : [];
        if (egneV.length) await api(`indkob?id=in.(${egneV.map(r => enc(r.id)).join(',')})`, { method: 'DELETE' });
        const uden = planV.filter(n => { const p = plan.find(x => x.navn === n); return p && !p.id; }), vaek = planV.filter(n => { const p = plan.find(x => x.navn === n); return p && p.id; }); // en vare uden for kataloget kan ikke stå derhjemme: den bliver krydset af og skjules (lagt)
        if (vaek.length || uden.length) await Madplan.saetKoebt(hus, [], vaek, uden);
        await hent(hus); tegn(); window.scrollTo(0, 0);
        toast(nye.length ? `${nye.length} ${nye.length === 1 ? 'vare er' : 'varer er'} lagt på plads derhjemme` : 'Listen er ryddet', { fortryd: async () => {
          if (lagt.length) await api(`hjemme?id=in.(${lagt.map(h => enc(h.id)).join(',')})`, { method: 'DELETE' });
          if (egneV.length) await api('indkob', { method: 'POST', body: egneV.map(r => ({ tekst: r.tekst, krydset: true, husstand_id: hus })) });
          if (vaek.length || uden.length) await Madplan.saetKoebt(hus, vaek, [], [], uden);
          if (HUS === hus && $('#ik-liste')) { await hent(hus); tegn(); }
        } });
      } finally { if (el.isConnected) el.disabled = false; }
    }
  });
  return { side, antal, laegSammen, mgdTekst, kanTilfoeje, fraOpskrift };
})();

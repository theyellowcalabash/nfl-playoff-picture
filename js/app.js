/* The page: reads SNAPSHOT, loads live scores, runs the engine and draws everything. */
(() => {
  'use strict';
  const {
    TEAMS,
    parseScoreboard,
    newStand,
    addGame,
    seedConf,
    currentGame,
    rateTeams,
    powerIndex,
    homeWinProb,
    createSim,
    METRICS,
    hits,
    split,
  } = Engine;

  const $ = (id) => document.getElementById(id);
  // N seasons are simulated; the page first draws after FIRST of them
  const N = 40000,
    FIRST = 8000,
    SEASON = SNAPSHOT.season;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
  // Table columns: k metric key, h heading, m phone heading, grp seeds or rounds, say how it reads in a sentence
  const COLS = [
    ...[1, 2, 3, 4, 5, 6, 7].map((i) => ({ k: 's' + i, h: i, grp: 's', gap: i === 5, say: i + ' seed' })),
    { k: 'division', h: 'Win div.', grp: 'r', gap: 1, say: 'win the division' },
    { k: 'playoffs', h: 'Playoffs', m: 'Make it', grp: 'r', say: 'make the playoffs' },
    { k: 'div', h: 'Div. round', m: 'Div. rd', grp: 'r', gap: 1, say: 'reach the divisional round' },
    { k: 'conf', h: 'Conf. title', grp: 'r', say: 'reach the conference title game' },
    { k: 'sb', h: 'Super Bowl', grp: 'r', say: 'reach the Super Bowl' },
    { k: 'champ', h: 'Win it all', grp: 'r', say: 'win the Super Bowl' },
  ];
  const DIVN = ['East', 'North', 'South', 'West'],
    ROUNDS = { 1: 'Wild card', 2: 'Divisional', 3: 'Conference titles', 5: 'Super Bowl' };
  const val = (T, k) =>
    k[0] === 's' && k !== 'sb'
      ? T.seed[+k[1]]
      : k === 'division'
        ? T.seed[1] + T.seed[2] + T.seed[3] + T.seed[4]
        : T.round[{ playoffs: 1, div: 2, conf: 3, sb: 4, champ: 5 }[k]];
  const fmt = (p) =>
    p < 1e-9 ? '–' : p < 0.005 ? '<1' : p > 1 - 1e-9 ? '100' : p >= 0.995 ? '>99' : String(Math.round(p * 100));
  const pct = (p) => (p < 1e-9 ? '0%' : fmt(p) + '%');

  let games = SNAPSHOT.games,
    source = { live: false, at: SNAPSHOT.at },
    base = null,
    view = null,
    rat,
    now,
    rec,
    power,
    notice = '',
    undos = [];
  const st = {
    conf: 1,
    div: -1,
    sort: 'now',
    cols: 'seeds',
    color: 'chance',
    even: false,
    week: '', // the week picked in the game list, or '' to follow the current week
    mine: [],
    ifs: [],
    mode: 'team',
    team: -1,
    game: '',
    metric: 'playoffs',
    group: 'c1',
  };
  try {
    const s = JSON.parse(localStorage.getItem('nfl-pic-' + SEASON) || '{}');
    for (const k of ['conf', 'div', 'mine', 'ifs', 'even']) if (k in s) st[k] = s[k];
    st.group = st.conf < 2 ? 'c' + st.conf : 'mine';
  } catch {}
  const save = () => {
    try {
      localStorage.setItem(
        'nfl-pic-' + SEASON,
        JSON.stringify({ conf: st.conf, div: st.div, mine: st.mine, ifs: st.ifs, even: st.even }),
      );
    } catch {}
  };
  const byId = (id) => games.find((g) => g.id === id);
  const T = (i) => TEAMS[i];
  const nth = (n) => n + (n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
  const signed = (x) => {
    const r = Math.abs(x).toFixed(1);
    return r === '0.0' ? r : (x > 0 ? '+' : '−') + r;
  };
  const lum = (h) => {
    const [r, g, b] = [0, 2, 4].map((i) => {
      const v = parseInt(h.substr(i, 2), 16) / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const tag = (i) =>
    `<span class="a" style="background:#${T(i).color};color:${lum(T(i).color) > 0.19 ? '#000' : '#fff'}">${T(i).abbr}</span>`;
  const seg = (el, items, on, fn) => {
    el.innerHTML = items
      .map(([v, l]) => `<button data-v="${v}" aria-pressed="${String(v) === String(on)}">${l}</button>`)
      .join('');
    el.onclick = (e) => {
      const b = e.target.closest('button');
      if (b) fn(b.dataset.v);
    };
  };
  const wkKey = (g) => g.type + '-' + g.week,
    wkName = (k) => {
      const [t, w] = k.split('-');
      return t === '3' ? ROUNDS[w] || 'Playoffs' : 'Week ' + w;
    };
  const match = (g) => `${T(g.a).name} at ${T(g.h).name}`;
  const actual = (g) => (g.st < 2 ? '' : g.hs > g.as ? 'h' : g.hs < g.as ? 'a' : 't');

  /* ---------- What-ifs: [{id, picks:[[game, 'h'|'a'|'t']], on, run?}] ---------- */
  const forced = () => {
    const m = new Map();
    for (const w of st.ifs) if (w.on) for (const [g, r] of w.picks) m.set(g, r);
    return m;
  };
  const remember = () => {
    notice = '';
    undos.push(JSON.stringify(st.ifs));
    if (undos.length > 50) undos.shift();
  };
  // The newest what-if wins: switch off any other that says something different about the same game
  function clash(w) {
    const off = st.ifs.filter(
      (o) => o !== w && o.on && o.picks.some(([g, r]) => w.picks.some(([g2, r2]) => g === g2 && r !== r2)),
    );
    switchOff(off);
  }
  function switchOff(list) {
    for (const w of list) w.on = false;
    if (list.length) notice = `Switched off “${list.map(label).join('” and “')}” because it conflicts.`;
  }
  function pick(id, r) {
    remember();
    const cur = forced().get(id),
      one = st.ifs.find((w) => !w.run && w.picks[0][0] === id),
      g = byId(id);
    if (cur === r || actual(g) === r) {
      st.ifs = st.ifs.filter((w) => w !== one);
      switchOff(st.ifs.filter((w) => w.on && w.picks.some((p) => p[0] === id && p[1] !== actual(g))));
    } else {
      const w = one || { id: 'w' + Date.now() + Math.random(), picks: [], on: true };
      w.picks = [[id, r]];
      w.on = true;
      if (!one) st.ifs.push(w);
      clash(w);
    }
    changed();
  }
  function addRun(t, win) {
    const gs = games.filter((g) => g.type === 2 && g.st < 2 && (g.h === t || g.a === t));
    if (!gs.length) return;
    remember();
    const w = {
      id: 'w' + Date.now(),
      run: [t, win],
      picks: gs.map((g) => [g.id, (g.h === t) === win ? 'h' : 'a']),
      on: true,
    };
    st.ifs = st.ifs.filter((o) => !(o.run && o.run[0] === t));
    st.ifs.push(w);
    clash(w);
    changed();
  }
  function label(w) {
    if (w.run) return `${T(w.run[0]).name} ${w.run[1] ? 'win' : 'lose'} out`;
    const g = byId(w.picks[0][0]),
      r = w.picks[0][1];
    if (!g) return 'Game';
    return r === 't'
      ? `${T(g.a).name} and ${T(g.h).name} tie`
      : `${T(r === 'h' ? g.h : g.a).name} beat ${T(r === 'h' ? g.a : g.h).name}`;
  }
  function prune() {
    // drop picks for games that have since finished, unless they rewrite a result that was already final when picked
    for (const w of st.ifs)
      w.picks = w.picks.filter(([id, , past]) => {
        const g = byId(id);
        return g && (g.st < 2 || past);
      });
    st.ifs = st.ifs.filter((w) => w.picks.length);
  }
  function changed() {
    for (const w of st.ifs)
      for (const p of w.picks) {
        const g = byId(p[0]);
        if (g && g.st === 2) p[2] = 1;
      }
    save();
    draw();
    need.scen = true;
    pump();
  }

  /* ---------- Running simulations in slices so the page stays responsive ---------- */
  const need = { base: true, scen: true };
  let busy = false;
  const chan = new MessageChannel(),
    waits = [];
  chan.port1.onmessage = () => waits.shift()();
  const breathe = () =>
    new Promise((r) => {
      waits.push(r);
      chan.port2.postMessage(0);
    });
  async function go(sim, stop, first) {
    let early = false;
    for (;;) {
      const t = performance.now();
      let end = false;
      while (!end && performance.now() - t < 14) end = sim.step(200);
      $('bar').style.width = end ? 0 : (100 * sim.done) / N + '%';
      if (end) return true;
      if (!early && sim.done >= FIRST) {
        early = true;
        first();
      }
      await breathe();
      if (stop()) return false;
    }
  }
  async function pump() {
    if (busy) return;
    busy = true;
    try {
      while (need.base || need.scen) {
        if (need.base) {
          need.base = false;
          rat = rateTeams(games);
          const s = createSim(games, { even: st.even, rat, n: N });
          const had = base;
          if (
            await go(
              s,
              () => need.base,
              () => {
                if (!had) show(s, null, FIRST);
              },
            )
          ) {
            base = s;
            need.scen = true;
          }
          continue;
        }
        need.scen = false;
        const f = forced();
        if (!f.size) {
          show(base, null, N);
          continue;
        }
        const s = createSim(games, { forced: f, even: st.even, rat, n: N });
        if (
          await go(
            s,
            () => need.base || need.scen,
            () => show(base, s, FIRST),
          )
        )
          show(base, s, N);
      }
    } finally {
      busy = false;
      $('bar').style.width = 0;
    }
  }
  function show(b, s, k) {
    k = Math.min(k, b.done, s ? s.done : N);
    view = { sim: s || b, b: b.tally(k), s: s ? s.tally(k) : null };
    if (st.team < 0) {
      const p = (i) => Math.abs(val(view.b[i], st.metric === 'champ' ? 'champ' : 'playoffs') - 0.5);
      st.team = TEAMS.filter((t) => st.conf > 1 || t.conf === st.conf)
        .map((t) => t.id)
        .sort((x, y) => p(x) - p(y))[0];
    }
    draw();
  }

  /* ---------- Drawing ---------- */
  const narrow = matchMedia('(max-width:700px)');
  narrow.addEventListener('change', () => draw());
  function standings() {
    const S = newStand();
    rec = TEAMS.map(() => [0, 0, 0]);
    for (const g of games)
      if (g.type === 2 && g.st === 2) {
        addGame(S, g.h, g.a, g.hs, g.as);
        const d = Math.sign(g.hs - g.as);
        rec[g.h][d > 0 ? 0 : d < 0 ? 1 : 2]++;
        rec[g.a][d < 0 ? 0 : d > 0 ? 1 : 2]++;
      }
    now = [];
    for (const c of [0, 1]) seedConf(S, c, 16, () => 0.5).forEach((t, i) => (now[t] = i + 1));
    rankPower();
  }
  // The power index with everyone's places, and their places before the latest week's results
  function rankPower() {
    const order = (x) => TEAMS.map((t) => t.id).sort((a, b) => x[b] - x[a]),
      places = (x) => order(x).reduce((p, t, i) => ((p[t] = i + 1), p), []),
      week = (g) => (g.type === 3 ? 18 : 0) + g.week;
    const done = games.filter((g) => g.st === 2).sort((a, b) => week(a) - week(b)),
      before = done.filter((g) => week(g) < week(done[done.length - 1]));
    const p = powerIndex(done);
    power = {
      ...p,
      any: done.length > 0,
      order: order(p.index),
      place: places(p.index),
      offPlace: places(p.off),
      defPlace: places(p.def),
      hardest: places(p.schedule),
      was: before.length ? places(powerIndex(before).index) : null,
      since: before.length ? wkName(wkKey(before[before.length - 1])).toLowerCase() : '',
    };
  }
  const record = (i) => rec[i][0] + '-' + rec[i][1] + (rec[i][2] ? '-' + rec[i][2] : '');
  const time = (d, o) => new Date(d).toLocaleString([], o);
  function drawStatus() {
    const reg = games.filter((g) => g.type === 2),
      fin = reg.filter((g) => g.st === 2).length,
      live = games.filter((g) => g.st === 1).length,
      late = source.live ? 0 : games.filter((g) => g.st === 0 && !g.tbd && Date.parse(g.date) < Date.now()).length;
    const at = time(source.at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    $('status').textContent =
      `${fin} of ${reg.length} regular-season games final${live ? `, ${live} in progress` : ''}. ` +
      (source.live
        ? `Live from ESPN, checked ${at}.`
        : `Results saved ${at}${late ? `; ${late} ${late > 1 ? 'games have' : 'game has'} kicked off since` : ''}.`);
    $('field').innerHTML =
      [10, 20, 30, 40, 50, 60, 70, 80, 90]
        .map((x) => `<span style="left:${x}%">${x > 50 ? 100 - x : x}</span>`)
        .join('') +
      `<svg viewBox="0 0 46 28" style="left:${Math.min(97, (100 * fin) / reg.length)}%"><path d="M1 14Q12 1 23 1t22 13Q34 27 23 27T1 14Z" fill="#7a3d1c"/><path d="M1 14Q12 27 23 27t22-13Q34 21 23 21T1 14Z" fill="#5c2b12"/><path d="M14 12h18M17 9v6M21 9v6M25 9v6M29 9v6" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/></svg>`;
  }
  function drawIfs() {
    $('chips').innerHTML = st.ifs
      .map(
        (w) =>
          `<div class="chip"><button role="switch" aria-checked="${w.on}" data-sw="${esc(w.id)}"><i></i><b>${esc(label(w))}</b></button><button class="x" data-rm="${esc(w.id)}" aria-label="Remove ${esc(label(w))}">×</button></div>`,
      )
      .join('');
    $('undo').hidden = !undos.length;
    $('clear').hidden = !st.ifs.length;
    const m = $('moves'),
      note = notice ? `<span class="notice">${esc(notice)}</span>` : '';
    if (!st.ifs.length) {
      m.innerHTML = '<span>None yet. Pick a winner in any game and every number updates.</span>';
      return;
    }
    if (!forced().size) {
      m.innerHTML = '<span>All switched off, so these are the real odds.</span>';
      return;
    }
    if (!view || !view.s) {
      m.innerHTML = note + '<span>Simulating…</span>';
      return;
    }
    const L = [];
    for (const t of TEAMS) {
      let b = null;
      for (const [k, l] of [
        ['playoffs', 'playoffs'],
        ['division', 'division'],
        ['s1', '1 seed'],
        ['champ', 'title'],
      ]) {
        const x = val(view.b[t.id], k),
          y = val(view.s[t.id], k);
        if (!b || Math.abs(y - x) > Math.abs(b[2] - b[1]) + 0.005) b = [l, x, y];
      }
      if (Math.abs(b[2] - b[1]) >= 0.01) L.push([t, ...b]);
    }
    L.sort((p, q) => Math.abs(q[3] - q[2]) - Math.abs(p[3] - p[2]));
    m.innerHTML =
      note +
      (L.length
        ? L.slice(0, 7)
            .map(([t, l, x, y]) => `<span><b>${t.name}</b> ${l} ${pct(x)} → <b>${pct(y)}</b></span>`)
            .join('')
        : '<span>No team moves by a full point.</span>');
  }
  const shown = () =>
    st.conf > 1
      ? st.mine.slice()
      : TEAMS.filter((t) => t.conf === st.conf && (st.div < 0 || t.div % 4 === st.div)).map((t) => t.id);
  function drawTable() {
    const s = view && view.s,
      change = s && st.color === 'change';
    seg(
      $('conf'),
      [
        [1, 'NFC'],
        [0, 'AFC'],
        [2, 'My teams'],
      ],
      st.conf,
      (v) => {
        st.conf = +v;
        st.group = st.conf < 2 ? 'c' + v : 'mine';
        if (st.conf < 2 && T(st.team) && T(st.team).conf !== st.conf) st.team = -1;
        if (view && st.team < 0) show(base || view.sim, view.s ? view.sim : null, N);
        save();
        draw();
      },
    );
    $('divs').hidden = st.conf > 1;
    seg($('divs'), [[-1, 'All'], ...DIVN.map((d, i) => [i, d])], st.div, (v) => {
      st.div = +v;
      st.group = +v < 0 ? 'c' + st.conf : 'd' + (st.conf * 4 + +v);
      save();
      draw();
    });
    $('color').hidden = !s;
    seg(
      $('color'),
      [
        ['chance', 'Chances'],
        ['change', 'Change only'],
      ],
      st.color,
      (v) => {
        st.color = v;
        draw();
      },
    );
    seg(
      $('cols'),
      [
        ['seeds', 'Seeds'],
        ['rounds', 'Rounds'],
      ],
      st.cols,
      (v) => {
        st.cols = v;
        draw();
      },
    );
    let ids = shown();
    const cur = s || (view && view.b);
    if (!ids.length) {
      $('table').innerHTML =
        '<p>No teams starred yet. Tap ☆ beside a team in the NFC or AFC table to build your own group.</p>';
      $('tnote').textContent = '';
      return;
    }
    ids.sort(
      (x, y) =>
        (st.sort !== 'now' && cur ? val(cur[y], st.sort) - val(cur[x], st.sort) : 0) || now[x] - now[y] || x - y,
    );
    const slim = narrow.matches,
      cols = slim ? COLS.filter((c) => (c.grp === 's') === (st.cols === 'seeds')) : COLS,
      wide = (g, n, t) =>
        slim && (g === 's') !== (st.cols === 'seeds')
          ? ''
          : `<th class="${g}${n === 4 && g === 's' ? '' : ' gap'}" colspan="${n}">${t}</th>`;
    const cut = st.sort === 'now' && st.conf < 2 && st.div < 0,
      head = (c) =>
        `<th scope="col" class="${c.grp}${c.gap ? ' gap' : ''}" aria-sort="${st.sort === c.k ? 'descending' : 'none'}"><button data-sort="${c.k}" aria-pressed="${st.sort === c.k}" data-tip="Sort by chance to ${c.grp === 's' ? 'get the ' : ''}${c.say}">${(slim && c.m) || c.h}</button></th>`;
    $('table').innerHTML =
      `<table><colgroup><col class="t"><col class="now">${cols.map(() => '<col>').join('')}</colgroup><thead><tr><th></th><th></th>${wide('s', 4, slim ? 'Division winner' : 'Seed, division winner')}${wide('s', 3, slim ? 'Wild card' : 'Seed, wild card')}${wide('r', 2, 'Gets in')}${wide('r', 4, 'Gets as far as')}</tr><tr><th scope="col" style="text-align:left">Team</th><th scope="col"><button data-sort="now" aria-pressed="${st.sort === 'now'}" data-tip="Seed if the season ended today">Now</button></th>${cols.map(head).join('')}</tr></thead><tbody>` +
      ids
        .map(
          (t, i) =>
            (cut && i === 7 ? `<tr class="line" aria-hidden="true"><td colspan="${cols.length + 2}"></td></tr>` : '') +
            `<tr class="${t === st.team && st.mode === 'team' ? 'sel' : ''}"><th scope="row"><div class="tm"><button class="star" data-star="${t}" aria-pressed="${st.mine.includes(t)}" aria-label="My teams: ${T(t).name}">${st.mine.includes(t) ? '★' : '☆'}</button><button class="name" data-team="${t}" data-rec="${record(t)}" data-tip="${T(t).name}${power.any ? `: ${nth(power.place[t])} in the power index at ${signed(power.index[t])}` : ''}. Click to see which games matter to them.">${tag(t)}<span><b>${T(t).name}</b><small>${record(t)}</small></span></button></div></th><td class="now${now[t] < 8 ? ' in7' : ''}">${now[t]}</td>` +
            cols
              .map((c) => {
                if (!cur) return `<td class="${c.grp}${c.gap ? ' gap' : ''}"></td>`;
                const a = val(view.b[t], c.k),
                  b = val(cur[t], c.k),
                  d = Math.round((b - a) * 100),
                  tip = `${T(t).name}: ${pct(b)} to ${c.grp === 's' ? 'get the ' : ''}${c.say}${s ? `, ${pct(a)} without what-ifs` : ''}`;
                const p = change ? Math.min(90, Math.abs(d) * 3) : b ? 5 + 95 * b : 0,
                  dark = p > (change ? 78 : 74);
                return `<td class="${c.grp}${c.gap ? ' gap' : ''}${(!b && !change) || (change && !d) ? ' z' : ''}${dark ? ' k' : ''}" style="--p:${p.toFixed(0)}%${change ? `;--c:var(--${d > 0 ? 'up' : 'down'})` : ''}" data-tip="${esc(tip)}">${change ? (d ? (d > 0 ? '+' : '−') + Math.abs(d) : '·') : fmt(b).replace('<', '&lt;') + (s && d ? `<small>${slim ? (d > 0 ? '+' : '−') : d > 0 ? '▲' : '▼'}${Math.abs(d)}</small>` : '')}</td>`;
              })
              .join('') +
            '</tr>',
        )
        .join('') +
      '</tbody></table>';
    $('tnote').textContent = change
      ? 'Points gained or lost against the real odds, in blue and orange.'
      : `Percent chance of each. ${cut ? 'The line marks today’s playoff cut. ' : ''}${s ? 'Small numbers show the change from your what-ifs. ' : ''}Tap a column to sort, or a team to see what moves it.`;
  }
  function drawGames() {
    const keys = [
      ...new Set(
        games
          .slice()
          .sort((a, b) => a.type - b.type || a.week - b.week)
          .map(wkKey),
      ),
    ];
    const current = wkKey(currentGame(games, Date.now()));
    if (!keys.includes(st.week) || st.week === current) st.week = '';
    const week = st.week || current;
    $('week').innerHTML = keys
      .map((k) => {
        const l = games.filter((g) => wkKey(g) === k && g.st < 2).length;
        return `<option value="${k}"${k === week ? ' selected' : ''}>${wkName(k)}${l ? `, ${l} to play` : ', final'}</option>`;
      })
      .join('');
    const i = keys.indexOf(week);
    $('prev').disabled = i < 1;
    $('next').disabled = i > keys.length - 2;
    $('prev').dataset.k = keys[i - 1];
    $('next').dataset.k = keys[i + 1];
    const f = forced(),
      rt = rat || rateTeams(games);
    let last = '';
    const L = games
      .filter((g) => wkKey(g) === week)
      .sort(
        (a, b) => (b.st === 1) - (a.st === 1) || (a.st === 2) - (b.st === 2) || Date.parse(a.date) - Date.parse(b.date),
      );
    $('list').innerHTML = L.map((g) => {
      const w =
          g.st === 2
            ? 'Final. Pick the other side to rewrite it'
            : g.st === 1
              ? `${T(g.a).name} ${g.as}, ${T(g.h).name} ${g.hs}. ${g.clock}`
              : g.tbd
                ? 'Time to be decided'
                : time(g.date, {
                    weekday: 'short',
                    month: 'short',
                    day: 'numeric',
                    hour: 'numeric',
                    minute: '2-digit',
                  }),
        h = w === last ? '' : `<p class="when">${esc(w)}</p>`;
      last = w;
      const p = homeWinProb(g, rt, st.even),
        on = f.get(g.id),
        was = actual(g);
      const side = (r, t, q, sc) =>
        `<button data-g="${esc(g.id)}" data-r="${r}" aria-pressed="${on === r}" class="${was ? (was === r ? 'won' : 'lost') : ''}" aria-label="${T(t).name} win">${tag(t)}<span>${g.st === 2 ? sc : Math.round(Math.min(0.99, Math.max(0.01, q)) * 100) + '%'}</span></button>`;
      return (
        h +
        `<div class="gm">${side('a', g.a, 1 - p, g.as)}${g.type === 3 ? '<span class="at">at</span>' : `<button class="tie" data-g="${esc(g.id)}" data-r="t" aria-pressed="${on === 't'}">Tie</button>`}${side('h', g.h, p, g.hs)}</div>`
      );
    }).join('');
    $('winout').parentNode.hidden = !games.some((g) => g.type === 2 && g.st < 2);
    if (!$('runteam').options.length) {
      $('runteam').innerHTML = TEAMS.slice()
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((t) => `<option value="${t.id}">${t.name}</option>`)
        .join('');
    }
  }
  function drawPower() {
    const P = power,
      name = (t) => T(t).name;
    if (!P.any) {
      $('plead').textContent = 'The ranking starts once the first game of the season is final.';
      return;
    }
    const [a, b] = P.order,
      pts = (t) => P.index[t].toFixed(1);
    $('plead').textContent =
      pts(a) === pts(b)
        ? `The ${name(a)} and ${name(b)} are level at the top, both ${pts(a)} points a game better than an average team.`
        : `The ${name(a)} have played the best so far, ${pts(a)} points a game better than an average team. The ${name(b)} are next at ${pts(b)}.`;
    const top = Math.max(...P.index.map(Math.abs));
    const row = (t) => {
      const v = P.index[t],
        up = P.was ? P.was[t] - P.place[t] : 0,
        part = (x, place, tip) => `<td data-tip="${name(t)}: ${tip}">${signed(x)}<small>${nth(place)}</small></td>`;
      return (
        `<tr class="${st.mine.includes(t) ? 'mine' : ''}"><td class="pl"${up ? ` data-tip="${name(t)}: ${up > 0 ? 'up' : 'down'} ${Math.abs(up)} since ${P.since}"` : ''}>${P.place[t]}${up ? `<small>${up > 0 ? '▲' : '▼'}${Math.abs(up)}</small>` : ''}</td>` +
        `<th scope="row"><button class="name" data-team="${t}" data-rec="${record(t)}" data-tip="See which games matter to the ${name(t)}">${tag(t)}<span><b>${name(t)}</b><small>${record(t)}</small></span></button></th>` +
        `<td class="ix${v < 0 ? ' neg' : ''}" style="--from:${(Math.min(0, v / top) * 50).toFixed(1)}%;--len:${(Math.abs(v / top) * 50).toFixed(1)}%" data-tip="${name(t)}: ${Math.abs(v).toFixed(1)} points a game ${v < 0 ? 'worse' : 'better'} than an average team"><div><b>${signed(v)}</b><i></i></div></td>` +
        part(P.off[t], P.offPlace[t], `offense ${nth(P.offPlace[t])} of 32`) +
        part(P.def[t], P.defPlace[t], `defense ${nth(P.defPlace[t])} of 32`) +
        part(P.schedule[t], P.hardest[t], `${nth(P.hardest[t])} hardest schedule so far`) +
        '</tr>'
      );
    };
    const half = (ids) =>
      `<table><colgroup><col class="pl"><col class="t"><col><col class="n"><col class="n"><col class="n"></colgroup><thead><tr><th scope="col">Rank</th><th scope="col" class="l">Team</th><th scope="col">Index</th><th scope="col">Offense</th><th scope="col">Defense</th><th scope="col">Schedule</th></tr></thead><tbody>${ids.map(row).join('')}</tbody></table>`;
    $('ptable').innerHTML = half(P.order.slice(0, 16)) + half(P.order.slice(16));
    $('pnote').textContent =
      (P.was ? `Arrows show places moved since ${P.since}. ` : '') +
      (st.mine.length ? 'Your starred teams are highlighted. ' : '') +
      'Tap a team to see which games matter to it.';
  }
  const opt = (v, l, on) =>
    `<option value="${esc(v)}"${String(v) === String(on) ? ' selected' : ''}>${esc(l)}</option>`;
  function groupIds(g) {
    return g === 'all'
      ? TEAMS.map((t) => t.id)
      : g === 'mine'
        ? st.mine
        : TEAMS.filter((t) => (g[0] === 'c' ? t.conf === +g[1] : t.div === +g[1])).map((t) => t.id);
  }
  let all = false;
  function drawSwing() {
    seg(
      $('mode'),
      [
        ['team', 'One team, every game'],
        ['game', 'One game, every team'],
      ],
      st.mode,
      (v) => {
        st.mode = v;
        all = false;
        draw();
      },
    );
    if (!view) return;
    const sim = view.sim,
      f = forced(),
      test = METRICS[st.metric][1],
      open = sim.games.map((g, i) => [g, i]).filter(([g]) => !f.has(g.id));
    const mets = `<select id="metric" aria-label="Outcome">${Object.entries(METRICS)
      .map(([k, [l]]) => opt(k, l[0].toLowerCase() + l.slice(1), st.metric))
      .join('')}</select>`;
    let rows = [],
      quiet = 0;
    if (st.mode === 'team') {
      $('ask').innerHTML = `How each game moves the <select id="steam" aria-label="Team">${TEAMS.slice()
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((t) => opt(t.id, t.name, st.team))
        .join('')}</select> chance to ${mets}`;
      const y = hits(sim, st.team, test);
      for (const [g, i] of open) {
        const r = split(sim, y, i);
        if (r.na < 40 || r.nh < 40) continue;
        if (r.swing < Math.max(0.01, 3 * r.se)) {
          quiet++;
          continue;
        }
        rows.push({ g, r, who: `<span>${T(g.a).name} at ${T(g.h).name}<small>${wkName(wkKey(g))}</small></span>` });
      }
    } else {
      if (!open.some(([g]) => g.id === st.game)) {
        // start on the game that moves this group the most
        const outcomes = groupIds(st.group).map((t) => hits(sim, t, test));
        const total = (i) =>
          outcomes.reduce((sum, y) => {
            const r = split(sim, y, i);
            return sum + (r.swing > 3 * r.se ? r.swing : 0);
          }, 0);
        const c = open.map(([g, i]) => [g, total(i)]).sort((a, b) => b[1] - a[1])[0];
        st.game = c ? c[0].id : '';
      }
      $('ask').innerHTML =
        `How <select id="sgame" aria-label="Game">${open.map(([g]) => opt(g.id, `${match(g)}, ${wkName(wkKey(g)).toLowerCase()}`, st.game)).join('')}</select> moves the chance to ${mets} for <select id="sgroup" aria-label="Group">${opt('all', 'every team', st.group)}${opt('c1', 'the NFC', st.group)}${opt('c0', 'the AFC', st.group)}${[4, 5, 6, 7, 0, 1, 2, 3].map((d) => opt('d' + d, `the ${d > 3 ? 'NFC' : 'AFC'} ${DIVN[d % 4]}`, st.group)).join('')}${opt('mine', 'my teams', st.group)}</select>`;
      const e = open.find(([g]) => g.id === st.game);
      if (e)
        for (const t of groupIds(st.group)) {
          const r = split(sim, hits(sim, t, test), e[1]);
          if (r.na < 40 || r.nh < 40) continue;
          if (r.swing < Math.max(0.01, 3 * r.se)) {
            quiet++;
            continue;
          }
          rows.push({
            g: e[0],
            r,
            t,
            who: `${tag(t)}<span>${T(t).name}<small>${pct(r.now)} ${view.s ? 'with what-ifs' : 'now'}</small></span>`,
          });
        }
    }
    rows.sort((a, b) => b.r.swing - a.r.swing);
    const top = rows[0],
      more = rows.length - 10;
    const when = view.s ? 'with your what-ifs' : 'now',
      metric = METRICS[st.metric][0].toLowerCase().replace('super bowl', 'Super Bowl');
    if (st.mode === 'team') {
      const nowP = top ? top.r.now : hits(sim, st.team, test).reduce((s, x) => s + x, 0) / sim.done;
      $('lead').textContent = top
        ? `${T(st.team).name}: ${pct(nowP)} to ${metric} ${when}. The biggest game is ${match(top.g)}, worth ${Math.round(top.r.swing * 100)} points.`
        : `${T(st.team).name}: ${pct(nowP)} to ${metric} ${when}, and no single game left changes that by a full point.`;
    } else
      $('lead').textContent = !st.game
        ? 'Every remaining game is already decided by your what-ifs.'
        : top
          ? `${T(top.t).name} have the most riding on it: ${Math.round(top.r.swing * 100)} points.`
          : st.group === 'mine' && !st.mine.length
            ? 'Star some teams in the table above to use your own group.'
            : 'This game does not move any of these teams by a full point.';
    $('rows').hidden = !rows.length;
    $('rows').innerHTML = rows.length
      ? `<div class="ln">${[0, 0.25, 0.5, 0.75, 1].map((v) => `<i style="--v:${v}" data-v="${v * 100}%"></i>`).join('')}</div>` +
        rows
          .slice(0, all ? 99 : 10)
          .map(({ g, r, who }) => {
            const hi = r.h > r.a ? 'h' : 'a',
              lo = hi === 'h' ? 'a' : 'h',
              b = (x, c) =>
                `<button class="${c}" data-g="${esc(g.id)}" data-r="${x}" data-tip="Make it a what-if: ${T(x === 'h' ? g.h : g.a).name} win">${T(x === 'h' ? g.h : g.a).abbr} ${pct(r[x])}</button>`;
            return `<div class="sw"><div class="who">${who}</div><div class="tr" style="--lo:${r[lo].toFixed(4)};--hi:${r[hi].toFixed(4)};--now:${r.now.toFixed(4)}"><span class="b"></span><span class="n"></span><span class="d"></span><span class="d hi"></span>${b(lo, 'lo')}${b(hi, 'hi')}</div></div>`;
          })
          .join('')
      : '';
    $('snote').innerHTML =
      (rows.length
        ? 'Each end shows the chance if that team wins; the upright mark is the chance ' +
          when +
          '. Tap an end to make it a what-if. '
        : '') +
      (quiet
        ? `${quiet} other ${st.mode === 'team' ? (quiet > 1 ? 'games have' : 'game has') : quiet > 1 ? 'teams have' : 'team has'} no clear effect. `
        : '') +
      (more > 0 ? `<button class="btn" id="more">${all ? 'Show the top 10' : `Show ${more} more`}</button>` : '');
  }
  function draw() {
    const a = document.activeElement,
      key =
        a && a.id && !['prev', 'next'].includes(a.id)
          ? '#' + a.id
          : a &&
            a.dataset &&
            Object.keys(a.dataset)
              .filter((k) => k !== 'tip' && k !== 'k' && k !== 'rec')
              .map((k) => `[data-${k}="${CSS.escape(a.dataset[k])}"]`)
              .join(''),
      par = a && a.closest && a.closest('[id]') && a.closest('[id]') !== a ? '#' + a.closest('[id]').id + ' ' : '';
    drawStatus();
    drawIfs();
    drawTable();
    drawGames();
    drawPower();
    drawSwing();
    seg(
      $('odds'),
      [
        [false, 'Team strength'],
        [true, 'Every game 50–50'],
      ],
      st.even,
      (v) => {
        st.even = v === 'true';
        save();
        draw();
        need.base = true;
        pump();
      },
    );
    if (key && document.activeElement === document.body) {
      const n = document.querySelector(par + key);
      if (n) n.focus({ preventScroll: true });
    }
  }

  /* ---------- Tabs: the address ends in #power-index while that one is open, so it can be linked to ---------- */
  let tab = '';
  function openTab(t) {
    tab = t;
    $('v-odds').hidden = t !== 'odds';
    $('v-power').hidden = t !== 'power';
    for (const a of $('tabs').children)
      if (a.dataset.tab === t) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
  }
  function goTab(t) {
    if (t === tab) return;
    try {
      history.pushState(null, '', document.querySelector(`[data-tab="${t}"]`).hash);
    } catch {}
    openTab(t);
  }
  const tabInAddress = () => openTab(location.hash === '#power-index' ? 'power' : 'odds');
  window.addEventListener('hashchange', tabInAddress);
  $('tabs').addEventListener('click', (e) => {
    const a = e.target.closest('a');
    if (!a || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    goTab(a.dataset.tab);
  });

  /* ---------- Events ---------- */
  document.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    $('tip').hidden = true;
    if (d.g) pick(d.g, d.r);
    else if (d.sw) {
      remember();
      const w = st.ifs.find((w) => w.id === d.sw);
      w.on = !w.on;
      if (w.on) clash(w);
      changed();
    } else if (d.rm) {
      remember();
      st.ifs = st.ifs.filter((w) => w.id !== d.rm);
      changed();
    } else if (d.sort) {
      st.sort = st.sort === d.sort ? 'now' : d.sort;
      draw();
    } else if (d.star) {
      const t = +d.star;
      st.mine = st.mine.includes(t) ? st.mine.filter((x) => x !== t) : [...st.mine, t];
      save();
      draw();
    } else if (d.team) {
      st.team = +d.team;
      st.mode = 'team';
      all = false;
      draw();
      const switched = tab !== 'odds';
      if (switched) {
        goTab('odds');
        if ($('steam')) $('steam').focus({ preventScroll: true });
      }
      $('ask').scrollIntoView({
        block: 'start',
        behavior: switched || matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth',
      });
    } else if (b.id === 'more') {
      all = !all;
      drawSwing();
    } else if (b.id === 'prev' || b.id === 'next') {
      st.week = d.k;
      drawGames();
    } else if (b.id === 'winout' || b.id === 'loseout') addRun(+$('runteam').value, b.id === 'winout');
    else if (b.id === 'undo') {
      if (undos.length) {
        notice = '';
        st.ifs = JSON.parse(undos.pop());
        changed();
      }
    } else if (b.id === 'clear') {
      remember();
      st.ifs = [];
      changed();
    } else if (b.id === 'refresh') loadLive(true);
  });
  document.addEventListener('change', (e) => {
    const v = e.target.value,
      k = { week: 'week', metric: 'metric', sgame: 'game', sgroup: 'group' }[e.target.id];
    if (k) {
      st[k] = v;
      k === 'week' ? drawGames() : drawSwing();
    } else if (e.target.id === 'steam') {
      st.team = +v;
      draw();
    }
  });
  const tip = (e) => {
    const t = e.target.closest && e.target.closest('[data-tip]'),
      el = $('tip');
    if (!t || e.pointerType === 'touch') {
      el.hidden = true;
      return;
    }
    el.textContent = t.dataset.tip;
    el.hidden = false;
    const r = t.getBoundingClientRect(),
      w = el.offsetWidth,
      h = el.offsetHeight;
    el.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + 'px';
    el.style.top = (r.top - h - 6 > 4 ? r.top - h - 6 : r.bottom + 6) + 'px';
  };
  document.addEventListener('pointerover', tip);
  document.addEventListener('focusin', (e) => {
    if (e.target.matches(':focus-visible')) tip(e);
  });
  document.addEventListener('scroll', () => ($('tip').hidden = true), { passive: true });

  /* ---------- Live scores: only weeks that are not finished yet ---------- */
  let loading = false;
  async function loadLive(asked) {
    if (loading) return;
    loading = true;
    $('refresh').disabled = true;
    // [season type, week] pairs. Playoff weeks are 1, 2, 3 and 5; week 4 is the Pro Bowl
    const weeks = [...new Set(games.filter((g) => g.type === 2 && g.st < 2).map((g) => g.week))].map((w) => [2, w]);
    if (!weeks.length || Date.now() > Date.UTC(SEASON + 1, 0, 9)) for (const w of [1, 2, 3, 5]) weeks.push([3, w]);
    try {
      const got = (
        await Promise.all(
          weeks.map(async ([t, w]) => {
            const r = await fetch(
              `https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?seasontype=${t}&week=${w}&dates=${SEASON}`,
              { signal: AbortSignal.timeout(9000) },
            );
            if (!r.ok) throw Error(r.status);
            return parseScoreboard(await r.json());
          }),
        )
      ).flat();
      const old = new Map(games.map((g) => [g.id, g])),
        sig = () => JSON.stringify([...old.values()].map((g) => [g.id, g.st, g.hs, g.as, g.left, g.line, g.date])),
        before = sig();
      for (const g of got) {
        const o = old.get(g.id);
        if (g.line == null && o) g.line = o.line;
        old.set(g.id, g);
      }
      source = { live: true, at: new Date().toISOString() };
      if (sig() !== before) {
        games = [...old.values()];
        prune();
        save();
        standings();
        draw();
        need.base = true;
        pump();
      } else drawStatus();
    } catch (err) {
      source = { live: false, at: source.at };
      drawStatus();
      if (asked) $('status').textContent += ' ESPN could not be reached from here.';
      else if (window.claude) $('refresh').hidden = true; // hosted on claude.ai, where outside requests are blocked
    }
    loading = false;
    $('refresh').disabled = false;
  }
  // While games are on, check for new scores every 90 seconds
  setInterval(() => {
    if (
      source.live &&
      !document.hidden &&
      games.some((g) => g.st === 1 || (g.st === 0 && !g.tbd && Date.parse(g.date) < Date.now()))
    )
      loadLive();
  }, 90000);

  /* ---------- Start ---------- */
  // Once the regular season is over, title odds are the interesting question
  if (!games.some((g) => g.type === 2 && g.st < 2)) st.metric = 'champ';
  tabInAddress();
  prune();
  standings();
  draw();
  loadLive().finally(pump);
})();

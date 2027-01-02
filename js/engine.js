/* The simulation engine: team ratings, NFL tiebreakers, the playoff bracket and the season simulator.
   No page code in here, so the tests can load it on its own. */
const Engine = (() => {
  'use strict';
  /* ---------- Teams ----------
   [abbreviation, name, color, division]. Divisions 0-3 are AFC East, North, South, West; 4-7 are the NFC's. */
  const TEAMS = [
    ['BUF', 'Bills', '00338d', 0],
    ['MIA', 'Dolphins', '008e97', 0],
    ['NE', 'Patriots', '002a5c', 0],
    ['NYJ', 'Jets', '115740', 0],
    ['BAL', 'Ravens', '29126f', 1],
    ['CIN', 'Bengals', 'fb4f14', 1],
    ['CLE', 'Browns', '472a08', 1],
    ['PIT', 'Steelers', '000000', 1],
    ['HOU', 'Texans', '021018', 2],
    ['IND', 'Colts', '003b75', 2],
    ['JAX', 'Jaguars', '007487', 2],
    ['TEN', 'Titans', '4495d2', 2],
    ['DEN', 'Broncos', 'fc4c02', 3],
    ['KC', 'Chiefs', 'e31837', 3],
    ['LV', 'Raiders', '000000', 3],
    ['LAC', 'Chargers', '0080c6', 3],
    ['DAL', 'Cowboys', '002a5c', 4],
    ['NYG', 'Giants', '003c7f', 4],
    ['PHI', 'Eagles', '06424d', 4],
    ['WSH', 'Commanders', '5a1414', 4],
    ['CHI', 'Bears', '0b1c3a', 5],
    ['DET', 'Lions', '0076b6', 5],
    ['GB', 'Packers', '204e32', 5],
    ['MIN', 'Vikings', '4f2683', 5],
    ['ATL', 'Falcons', 'a71930', 6],
    ['CAR', 'Panthers', '0085ca', 6],
    ['NO', 'Saints', 'd3bc8d', 6],
    ['TB', 'Buccaneers', 'bd1c36', 6],
    ['ARI', 'Cardinals', 'a40227', 7],
    ['LAR', 'Rams', '003594', 7],
    ['SF', '49ers', 'aa0000', 7],
    ['SEA', 'Seahawks', '69be28', 7],
  ].map(([abbr, name, color, div], id) => ({ id, abbr, name, color, div, conf: div >> 2 }));
  const NT = 32,
    TI = Object.fromEntries(TEAMS.map((t) => [t.abbr, t.id]));

  /* ---------- Games ----------
   Turns one ESPN scoreboard response into compact games:
     type     2 regular season, 3 playoffs
     h, a     home and away team index       hs, as   their scores
     st       0 not started, 1 in progress, 2 final
     left     share of the game still to play (1 before kickoff, 0 when final)
     line     expected home margin from the betting spread, or null
     tbd      kickoff time not set yet       clock    "5:39 - 3rd" while in progress */
  function parseScoreboard(json) {
    const out = [];
    for (const e of json.events || []) {
      const c = e.competitions && e.competitions[0];
      if (!c) continue;
      const H = c.competitors.find((x) => x.homeAway === 'home'),
        A = c.competitors.find((x) => x.homeAway === 'away');
      const h = TI[H && H.team.abbreviation],
        a = TI[A && A.team.abbreviation];
      if (h === undefined || a === undefined) continue;
      const s = c.status || e.status,
        ty = s.type;
      if (/CANCEL/.test(ty.name)) continue;
      const st = ty.state === 'post' && ty.completed ? 2 : ty.state === 'in' ? 1 : 0;
      const o = c.odds && c.odds[0],
        q = s.period || 0;
      out.push({
        id: String(e.id),
        type: e.season ? e.season.type : 2,
        week: e.week ? e.week.number : 0,
        date: e.date,
        h,
        a,
        hs: st ? +H.score || 0 : 0,
        as: st ? +A.score || 0 : 0,
        st,
        left: st === 1 ? (q > 4 ? 0.06 : Math.max(0.004, ((4 - q) * 900 + (s.clock || 0)) / 3600)) : st ? 0 : 1,
        line: o && typeof o.spread === 'number' ? -o.spread : null,
        neutral: !!c.neutralSite,
        tbd: c.timeValid === false,
        clock: st === 1 ? ty.shortDetail || '' : '',
      });
    }
    return out;
  }

  /* ---------- Standings ----------
   Per team: g games, hw half-wins (win 2, tie 1), and the same for division (dg, dw) and conference (cg, cw);
   pf/pa points for and against, cn net points in conference games.
   Per pair [team * NT + opponent]: mg games, mh half-wins, mw outright wins, md net points. */
  const I16 = (n) => new Int16Array(n);
  function newStand() {
    const S = {
      hw: I16(NT),
      g: I16(NT),
      dw: I16(NT),
      dg: I16(NT),
      cw: I16(NT),
      cg: I16(NT),
      pf: I16(NT),
      pa: I16(NT),
      cn: I16(NT),
      mh: I16(NT * NT),
      mg: I16(NT * NT),
      mw: I16(NT * NT),
      md: I16(NT * NT),
    };
    S.keys = Object.keys(S);
    return S;
  }
  function copyStand(d, s) {
    for (const k of s.keys) d[k].set(s[k]);
  }
  function addGame(S, h, a, hs, as) {
    const d = hs - as,
      ph = d > 0 ? 2 : d < 0 ? 0 : 1,
      pa = 2 - ph,
      x = h * NT + a,
      y = a * NT + h;
    S.hw[h] += ph;
    S.hw[a] += pa;
    S.g[h]++;
    S.g[a]++;
    S.pf[h] += hs;
    S.pa[h] += as;
    S.pf[a] += as;
    S.pa[a] += hs;
    S.mh[x] += ph;
    S.mh[y] += pa;
    S.mg[x]++;
    S.mg[y]++;
    S.md[x] += d;
    S.md[y] -= d;
    if (d > 0) S.mw[x]++;
    else if (d < 0) S.mw[y]++;
    if (TEAMS[h].conf === TEAMS[a].conf) {
      S.cw[h] += ph;
      S.cw[a] += pa;
      S.cg[h]++;
      S.cg[a]++;
      S.cn[h] += d;
      S.cn[a] -= d;
      if (TEAMS[h].div === TEAMS[a].div) {
        S.dw[h] += ph;
        S.dw[a] += pa;
        S.dg[h]++;
        S.dg[a]++;
      }
    }
  }

  /* ---------- NFL tiebreakers ----------
   Each step scores the tied clubs; only the best score survives, then the procedure restarts from the top. */
  // winning percentage from half-wins and games
  const pc = (w, g) => (g ? w / (2 * g) : 0);
  function keepBest(C, val) {
    let b = -1e9,
      R = [];
    for (const t of C) {
      const v = val(t);
      if (v > b) {
        b = v;
        R = [t];
      } else if (v === b) R.push(t);
    }
    return R;
  }
  const h2h = (S, C) => (t) => {
    let w = 0,
      g = 0;
    for (const o of C)
      if (o !== t) {
        w += S.mh[t * NT + o];
        g += S.mg[t * NT + o];
      }
    return pc(w, g);
  };
  function common(S, C, min) {
    const opp = [];
    for (let o = 0; o < NT; o++) {
      let ok = true;
      for (const t of C)
        if (!S.mg[t * NT + o]) {
          ok = false;
          break;
        }
      if (ok) opp.push(o);
    }
    if (!opp.length) return null;
    const sum = (M, t) => {
      let n = 0;
      for (const o of opp) n += M[t * NT + o];
      return n;
    };
    if (min) for (const t of C) if (sum(S.mg, t) < min) return null;
    return { pct: (t) => pc(sum(S.mh, t), sum(S.mg, t)), net: (t) => sum(S.md, t) };
  }
  // strength of victory: combined record of the teams beaten
  const sov = (S) => (t) => {
    let w = 0,
      g = 0;
    for (let o = 0; o < NT; o++) {
      const n = S.mw[t * NT + o];
      if (n) {
        w += n * S.hw[o];
        g += n * S.g[o];
      }
    }
    return pc(w, g);
  };
  // strength of schedule: combined record of every opponent
  const sos = (S) => (t) => {
    let w = 0,
      g = 0;
    for (let o = 0; o < NT; o++) {
      const n = S.mg[t * NT + o];
      if (n) {
        w += n * S.hw[o];
        g += n * S.g[o];
      }
    }
    return pc(w, g);
  };
  // combined ranking in points scored and allowed, among the conference or the whole league
  const ranks = (S, all) => (t) => {
    let r = 0;
    const c = TEAMS[t].conf;
    for (let o = 0; o < NT; o++)
      if (all || TEAMS[o].conf === c) {
        if (S.pf[o] > S.pf[t]) r++;
        if (S.pa[o] < S.pa[t]) r++;
      }
    return -r;
  };
  const same = () => 0;
  /* Steps in the league's order. Net touchdowns, the last step before a coin toss, is not simulated. */
  const DIV_STEPS = [
    (S, C) => h2h(S, C),
    (S) => (t) => pc(S.dw[t], S.dg[t]),
    (S, C) => {
      const c = common(S, C, 0);
      return c ? c.pct : same;
    },
    (S) => (t) => pc(S.cw[t], S.cg[t]),
    sov,
    sos,
    (S) => ranks(S, false),
    (S) => ranks(S, true),
    (S, C) => {
      const c = common(S, C, 0);
      return c ? c.net : same;
    },
    (S) => (t) => S.pf[t] - S.pa[t],
  ];
  const WC_STEPS = [
    null, // head to head, handled by sweep()
    (S) => (t) => pc(S.cw[t], S.cg[t]),
    (S, C) => {
      const c = common(S, C, 4);
      return c ? c.pct : same;
    },
    sov,
    sos,
    (S) => ranks(S, false),
    (S) => ranks(S, true),
    (S) => (t) => S.cn[t],
    (S) => (t) => S.pf[t] - S.pa[t],
  ];
  function sweep(S, C) {
    // two clubs: head to head. Three or more: only a clean sweep (or being swept) counts
    if (C.length === 2) return S.mg[C[0] * NT + C[1]] ? keepBest(C, h2h(S, C)) : C;
    for (const t of C)
      if (C.every((o) => o === t || (S.mg[t * NT + o] && S.mw[t * NT + o] === S.mg[t * NT + o]))) return [t];
    const R = C.filter((t) => !C.every((o) => o === t || (S.mg[t * NT + o] && S.mw[o * NT + t] === S.mg[t * NT + o])));
    return R.length ? R : C;
  }
  function breakTie(S, C, steps, coin) {
    outer: while (C.length > 1) {
      for (let i = 0; i < steps.length; i++) {
        const R = steps[i] ? keepBest(C, steps[i](S, C)) : sweep(S, C);
        if (R.length < C.length) {
          C = R;
          continue outer;
        }
      }
      return C[Math.floor(coin() * C.length)];
    }
    return C[0];
  }
  const byDiv = Array.from({ length: 8 }, (_, d) => TEAMS.filter((t) => t.div === d).map((t) => t.id));
  /* One conference's clubs in seed order: 4 division winners, then wild cards, upTo in total. */
  function seedConf(S, conf, upTo, coin) {
    const pct = (t) => pc(S.hw[t], S.g[t]),
      queues = [],
      winners = [],
      order = [];
    for (let d = conf * 4; d < conf * 4 + 4; d++) {
      let left = byDiv[d].slice();
      const q = [];
      while (left.length) {
        const t = breakTie(S, keepBest(left, pct), DIV_STEPS, coin);
        q.push(t);
        left = left.filter((x) => x !== t);
      }
      winners.push(q.shift());
      queues.push(q);
    }
    let W = winners;
    while (W.length) {
      const t = breakTie(S, keepBest(W, pct), WC_STEPS, coin);
      order.push(t);
      W = W.filter((x) => x !== t);
    }
    while (order.length < upTo) {
      // only each division's best remaining club is ever compared
      const t = breakTie(
        S,
        keepBest(
          queues.filter((q) => q.length).map((q) => q[0]),
          pct,
        ),
        WC_STEPS,
        coin,
      );
      order.push(t);
      queues.find((q) => q[0] === t).shift();
    }
    return order;
  }

  /* ---------- Current week ----------
   Returns a game from the week to show first: the next game to finish, or the season's last game when none is left.
   A game that kicked off over 12 hours ago counts as over even without a final score, so saved results that are out of
   date do not hold the page on an old week. */
  function currentGame(games, time) {
    const open = games.filter((g) => g.st < 2 && Date.parse(g.date) > time - 12 * 3600e3);
    return open.length
      ? open.reduce((a, b) => (Date.parse(b.date) < Date.parse(a.date) ? b : a))
      : games.reduce((a, b) => ((b.type - a.type || b.week - a.week) > 0 ? b : a));
  }

  /* ---------- Team ratings ----------
   Least squares on point margins (blowouts trimmed) with betting spreads as a much sharper observation. */
  const HFA = 1.7,
    SD = 12.8;
  function rateTeams(games) {
    const obs = [];
    for (const g of games) {
      const home = g.neutral ? 0 : HFA;
      if (g.st === 2) obs.push([g.h, g.a, Math.max(-24, Math.min(24, g.hs - g.as)) - home, 1 / 169]);
      if (g.line != null) obs.push([g.h, g.a, g.line - home, 1 / 9]);
    }
    const r = new Float64Array(NT),
      prior = 1 / 36;
    for (let it = 0; it < 200; it++) {
      const num = new Float64Array(NT),
        den = new Float64Array(NT).fill(prior);
      for (const [h, a, m, w] of obs) {
        num[h] += w * (m + r[a]);
        den[h] += w;
        num[a] += w * (r[h] - m);
        den[a] += w;
      }
      for (let i = 0; i < NT; i++) r[i] += 0.6 * (num[i] / den[i] - r[i]);
    }
    const mean = r.reduce((s, x) => s + x, 0) / NT;
    return r.map((x) => x - mean);
  }

  /* ---------- Power index ----------
   How well each team has played, from final scores only: no spreads, no live games, every game counted equally.
   Offense is points scored above what an average team would score against the same defenses, defense is points held
   below, and the index is their sum: points better than an average team on a neutral field. The winner's score is
   trimmed so no margin tops 24, and each side starts from a few average games so that short records are not extreme. */
  function powerIndex(games) {
    const index = new Float64Array(NT),
      off = new Float64Array(NT),
      def = new Float64Array(NT),
      schedule = new Float64Array(NT),
      played = new Float64Array(NT);
    const done = games.filter((g) => g.st === 2);
    if (!done.length) return { index, off, def, schedule, played };
    const sides = []; // [team, opponent, points scored]
    for (const g of done) {
      const edge = g.neutral ? 0 : HFA / 2;
      sides.push([g.h, g.a, Math.min(g.hs, g.as + 24) - edge], [g.a, g.h, Math.min(g.as, g.hs + 24) + edge]);
      played[g.h]++;
      played[g.a]++;
    }
    const avg = sides.reduce((sum, x) => sum + x[2], 0) / sides.length;
    for (let it = 0; it < 100; it++) {
      const o = new Float64Array(NT),
        d = new Float64Array(NT);
      for (const [t, opp, pts] of sides) o[t] += pts - avg + def[opp];
      for (let i = 0; i < NT; i++) off[i] = o[i] / (played[i] + 5);
      for (const [t, opp, pts] of sides) d[opp] += avg + off[t] - pts;
      for (let i = 0; i < NT; i++) def[i] = d[i] / (played[i] + 9);
    }
    for (const x of [off, def]) {
      const mean = x.reduce((sum, v) => sum + v, 0) / NT;
      for (let i = 0; i < NT; i++) x[i] -= mean;
    }
    for (let i = 0; i < NT; i++) index[i] = off[i] + def[i];
    // schedule: the average index of the opponents played so far
    for (const [t, opp] of sides) schedule[t] += index[opp] / played[t];
    return { index, off, def, schedule, played };
  }
  function ncdf(z) {
    const t = 1 / (1 + 0.2316419 * Math.abs(z)),
      d = 0.3989423 * Math.exp((-z * z) / 2);
    const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
    return z > 0 ? 1 - p : p;
  }
  function gameModel(g, rat, even) {
    // mean and spread of the final home margin
    const pre = even ? 0 : g.line != null ? g.line : rat[g.h] - rat[g.a] + (g.neutral ? 0 : HFA);
    if (g.st === 1) return { mu: g.hs - g.as + pre * g.left, sd: SD * Math.sqrt(g.left) };
    return { mu: pre, sd: SD };
  }
  const homeWinProb = (g, rat, even) => {
    const m = gameModel(g, rat, even);
    return ncdf(m.mu / m.sd);
  };

  /* ---------- Simulator ---------- */
  function rng(seed) {
    let a = seed | 0,
      b = 0x9e3779b9 | 0,
      c = 0x243f6a88 | 0,
      d = 1;
    const f = () => {
      const t = (((a + b) | 0) + d) | 0;
      d = (d + 1) | 0;
      a = b ^ (b >>> 9);
      b = (c + (c << 3)) | 0;
      c = (c << 21) | (c >>> 11);
      c = (c + t) | 0;
      return (t >>> 0) / 4294967296;
    };
    for (let i = 0; i < 15; i++) f();
    return f;
  }
  const REG = 2,
    POST = 3;
  /* forced: Map(game id -> 'h' | 'a' | 't'). Same seed every run, so two runs differ only because of what was forced. */
  function createSim(games, { forced = new Map(), even = false, rat, n }) {
    const base = newStand(),
      W = newStand(),
      open = [],
      post = new Map(),
      postList = [];
    for (const g of games) {
      if (g.type === REG) {
        if (g.st !== 2) {
          open.push(g);
          continue;
        }
        const fr = forced.get(g.id),
          was = g.hs > g.as ? 'h' : g.hs < g.as ? 'a' : 't',
          hi = Math.max(g.hs, g.as),
          lo = Math.min(g.hs, g.as);
        if (!fr || fr === was) addGame(base, g.h, g.a, g.hs, g.as);
        else if (fr === 't') addGame(base, g.h, g.a, hi, hi);
        else {
          const w = hi === lo ? hi + 3 : hi;
          addGame(base, g.h, g.a, fr === 'h' ? w : lo, fr === 'h' ? lo : w);
        }
      } else if (g.type === POST) {
        const k = Math.min(g.h, g.a) * NT + Math.max(g.h, g.a),
          m = gameModel(g, rat, even);
        const e = { g, m, i: -1 };
        if (g.st !== 2) {
          e.i = postList.length;
          postList.push(g);
        }
        post.set(k, e);
      }
    }
    const all = open.concat(postList),
      G = all.length,
      nr = open.length;
    const mod = open.map((g) => gameModel(g, rat, even)),
      f = all.map((g) => forced.get(g.id) || '');
    const seed = new Uint8Array(n * NT),
      round = new Uint8Array(n * NT),
      res = new Uint8Array(n * G).fill(9);
    const R = rng(20262027),
      coin = rng(77);
    let done = 0;
    const normal = () => Math.sqrt(-2 * Math.log(1 - R())) * Math.cos(6.283185307 * R());
    const z = new Float64Array(13);
    function duel(h, a, zi, neutral, o) {
      // playoff game, returns the winner
      const e = post.get(Math.min(h, a) * NT + Math.max(h, a));
      if (e) {
        const g = e.g;
        let hw;
        if (g.st === 2) {
          const p = forced.get(g.id);
          return (p ? p === 'h' : g.hs > g.as) ? g.h : g.a;
        }
        const fr = f[nr + e.i];
        hw = fr === 'h' ? true : fr === 'a' ? false : e.m.mu + e.m.sd * zi > 0;
        res[o + nr + e.i] = hw ? 2 : 0;
        return hw ? g.h : g.a;
      }
      const mu = even ? 0 : rat[h] - rat[a] + (neutral ? 0 : HFA);
      return mu + SD * zi > 0 ? h : a;
    }
    function one(s) {
      copyStand(W, base);
      const o = s * G;
      for (let i = 0; i < nr; i++) {
        const g = open[i],
          m = mod[i],
          x = m.mu + m.sd * normal(),
          u = R();
        let d = Math.round(x);
        if (d === 0) d = u < 0.1 && !even ? 0 : x > 0 ? 3 : -3;
        const fr = f[i];
        if (fr === 'h') {
          if (d <= 0) d = Math.max(1, -d);
        } else if (fr === 'a') {
          if (d >= 0) d = Math.min(-1, -d);
        } else if (fr === 't') d = 0;
        const lo = Math.round(10 + u * 16);
        addGame(W, g.h, g.a, d > 0 ? lo + d : lo, d < 0 ? lo - d : lo);
        res[o + i] = d > 0 ? 2 : d < 0 ? 0 : 1;
      }
      for (let i = 0; i < 13; i++) z[i] = normal();
      const p = s * NT,
        champs = [];
      for (let c = 0; c < 2; c++) {
        const q = seedConf(W, c, 7, coin),
          sd = {},
          k = c * 6;
        for (let i = 0; i < 7; i++) {
          seed[p + q[i]] = i + 1;
          round[p + q[i]] = 1;
          sd[q[i]] = i;
        }
        const w = [
          q[0],
          duel(q[1], q[6], z[k], false, o),
          duel(q[2], q[5], z[k + 1], false, o),
          duel(q[3], q[4], z[k + 2], false, o),
        ].sort((x, y) => sd[x] - sd[y]);
        for (const t of w) round[p + t] = 2;
        const v = [duel(w[0], w[3], z[k + 3], false, o), duel(w[1], w[2], z[k + 4], false, o)].sort(
          (x, y) => sd[x] - sd[y],
        );
        round[p + v[0]] = round[p + v[1]] = 3;
        const ch = duel(v[0], v[1], z[k + 5], false, o);
        round[p + ch] = 4;
        champs.push(ch);
      }
      round[p + duel(champs[0], champs[1], z[12], true, o)] = 5;
    }
    return {
      n,
      G,
      games: all,
      seed,
      round,
      res,
      get done() {
        return done;
      },
      step(k) {
        for (let i = 0; i < k && done < n; i++) one(done++);
        return done >= n;
      },
      tally(k = done) {
        const T = TEAMS.map(() => ({ seed: new Float64Array(8), round: new Float64Array(6) }));
        for (let s = 0, p = 0; s < k; s++)
          for (let t = 0; t < NT; t++, p++) {
            T[t].seed[seed[p]]++;
            for (let r = round[p]; r > 0; r--) T[t].round[r]++;
          }
        for (const t of T) {
          for (let i = 0; i < 8; i++) t.seed[i] /= k;
          for (let i = 0; i < 6; i++) t.round[i] /= k;
        }
        return T;
      },
    };
  }
  /* Metrics the page can ask about. test(seed, round) */
  const METRICS = {
    playoffs: ['Make the playoffs', (s, r) => s > 0],
    division: ['Win the division', (s, r) => s > 0 && s < 5],
    bye: ['Get the 1 seed and bye', (s, r) => s === 1],
    div: ['Reach the divisional round', (s, r) => r >= 2],
    conf: ['Reach the conference title game', (s, r) => r >= 3],
    sb: ['Reach the Super Bowl', (s, r) => r >= 4],
    champ: ['Win the Super Bowl', (s, r) => r >= 5],
    s2: ['Get the 2 seed', (s) => s === 2],
    s3: ['Get the 3 seed', (s) => s === 3],
    s4: ['Get the 4 seed', (s) => s === 4],
    s5: ['Get the 5 seed', (s) => s === 5],
    s6: ['Get the 6 seed', (s) => s === 6],
    s7: ['Get the 7 seed', (s) => s === 7],
  };
  /* Chance of a metric for one club, split by the result of game index i: a = if the away side wins, h = if the home side wins */
  function hits(sim, t, test) {
    const y = new Uint8Array(sim.done);
    for (let s = 0, p = t; s < sim.done; s++, p += NT) y[s] = test(sim.seed[p], sim.round[p]) ? 1 : 0;
    return y;
  }
  function split(sim, y, i) {
    const c = [0, 0, 0],
      n = [0, 0, 0];
    let all = 0;
    for (let s = 0, o = i; s < sim.done; s++, o += sim.G) {
      const r = sim.res[o];
      all += y[s];
      if (r < 3) {
        n[r]++;
        c[r] += y[s];
      }
    }
    const a = c[0] / n[0],
      h = c[2] / n[2];
    const se = Math.sqrt((h * (1 - h) + 1e-5) / n[2] + (a * (1 - a) + 1e-5) / n[0]);
    return { now: all / sim.done, a, h, na: n[0], nh: n[2], se, swing: Math.abs(h - a) };
  }

  return {
    TEAMS,
    NT,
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
  };
})();

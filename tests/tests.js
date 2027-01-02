/* Open tests/index.html in a browser to run these. Nothing to install. */
(() => {
  'use strict';
  const {
    TEAMS, NT, parseScoreboard, newStand, addGame, seedConf, currentGame, rateTeams, powerIndex, homeWinProb, createSim,
    METRICS, hits, split,
  } = Engine;
  const id = Object.fromEntries(TEAMS.map((t) => [t.abbr, t.id]));
  const abbr = (list) => list.map((t) => TEAMS[t].abbr).join(' ');

  const tests = [];
  const test = (name, run) => tests.push({ name, run });
  const check = (ok, message) => {
    if (!ok) throw Error(message);
  };
  const near = (a, b) => Math.abs(a - b) < 1e-9;

  // Turn a fixture season into engine games. Weeks from `reopen` on are treated as not played yet.
  const season = (year, reopen = 99) =>
    SEASONS.find((s) => s.year === year).games.map(([week, h, hs, a, as, neutral], i) => {
      const done = week < reopen;
      return {
        id: `${year}-${i}`, type: 2, week, date: '', h: id[h], a: id[a], hs: done ? hs : 0, as: done ? as : 0,
        st: done ? 2 : 0, left: done ? 0 : 1, line: null, neutral: !!neutral, tbd: false, clock: '',
      };
    });
  const simulate = (games, n, options = {}) => {
    const sim = createSim(games, { rat: rateTeams(games), n, ...options });
    while (!sim.step(500));
    return sim;
  };

  for (const s of SEASONS)
    for (const conf of ['AFC', 'NFC'])
      test(`${s.year} ${conf}: all 16 places match ESPN's final order`, () => {
        const S = newStand();
        for (const g of season(s.year)) addGame(S, g.h, g.a, g.hs, g.as);
        const got = abbr(seedConf(S, conf === 'AFC' ? 0 : 1, 16, () => 0.5));
        check(got === s[conf], `expected ${s[conf]}, got ${got}`);
      });

  test('A finished season always gives the real seeds', () => {
    const T = simulate(season(2025), 200).tally();
    for (const conf of ['AFC', 'NFC'])
      SEASONS.find((s) => s.year === 2025)[conf]
        .split(' ')
        .forEach((t, i) => check(T[id[t]].seed[i < 7 ? i + 1 : 0] === 1, `${t} should be fixed`));
  });

  test('Every simulated season fills the bracket: 14, 8, 4, 2, 1', () => {
    const T = simulate(season(2024, 16), 2000).tally();
    [14, 8, 4, 2, 1].forEach((want, i) => {
      const got = T.reduce((sum, t) => sum + t.round[i + 1], 0);
      check(near(got, want), `round ${i + 1}: ${got} teams`);
    });
    for (const conf of [0, 1])
      for (let seed = 1; seed <= 7; seed++) {
        const got = TEAMS.filter((t) => t.conf === conf).reduce((sum, t) => sum + T[t.id].seed[seed], 0);
        check(near(got, 1), `seed ${seed} adds to ${got}`);
      }
  });

  test('The same inputs give the same answer', () => {
    const games = season(2023, 17);
    const a = simulate(games, 1000), b = simulate(games, 1000);
    check(a.seed.every((x, i) => x === b.seed[i]) && a.round.every((x, i) => x === b.round[i]), 'runs differ');
  });

  test('A what-if forces the picked result every time', () => {
    const games = season(2024, 17), open = games.filter((g) => !g.st);
    const picks = ['h', 'a', 't'], want = { h: 2, a: 0, t: 1 };
    const sim = simulate(games, 500, { forced: new Map(picks.map((p, i) => [open[i].id, p])) });
    for (let s = 0; s < sim.n; s++)
      picks.forEach((p, i) => check(sim.res[s * sim.G + i] === want[p], `${p} was not forced in season ${s}`));
  });

  test('Rewriting past results changes the seeds', () => {
    // Give the 2025 Cardinals, last in the NFC, a win in every game
    const games = season(2025), ari = id.ARI;
    const forced = new Map(games.filter((g) => g.h === ari || g.a === ari).map((g) => [g.id, g.h === ari ? 'h' : 'a']));
    check(simulate(games, 50, { forced }).tally()[ari].seed[1] === 1, 'a 17-0 team should have the 1 seed');
  });

  test('Splitting by a game agrees with forcing that game', () => {
    const games = season(2025, 17), n = 20000, plain = simulate(games, n);
    const metric = METRICS.playoffs[1];
    let compared = 0;
    for (let i = 0; i < 4; i++) {
      const g = plain.games[i], locked = simulate(games, n, { forced: new Map([[g.id, 'h']]) });
      for (const t of [g.h, g.a]) {
        const got = split(plain, hits(plain, t, metric), i).h;
        const want = hits(locked, t, metric).reduce((sum, y) => sum + y, 0) / n;
        check(Math.abs(got - want) < 0.03, `${TEAMS[t].abbr}: ${got.toFixed(3)} split, ${want.toFixed(3)} forced`);
        compared++;
      }
    }
    return `${compared} comparisons`;
  });

  test('Ratings beat a coin flip over the last three weeks, 2020 to 2025', () => {
    let games = 0, right = 0, loss = 0;
    for (const { year } of SEASONS) {
      const first = (year === 2020 ? 17 : 18) - 2, full = season(year);
      const rat = rateTeams(full.filter((g) => g.week < first));
      for (const g of full.filter((g) => g.week >= first && g.hs !== g.as)) {
        const p = homeWinProb({ ...g, st: 0 }, rat, false), won = g.hs > g.as;
        games++;
        right += p > 0.5 === won;
        loss -= Math.log(won ? p : 1 - p);
      }
    }
    const share = right / games;
    check(share > 0.6 && loss / games < Math.log(2), `${share.toFixed(3)} right, log loss ${(loss / games).toFixed(3)}`);
    return `${games} games, ${(100 * share).toFixed(0)}% right, log loss ${(loss / games).toFixed(3)} against 0.693`;
  });

  const same = (a, b) => a.every((x, i) => near(x, b[i]));
  const final = (h, a, hs, as, neutral = true) => ({ type: 2, week: 1, h, a, hs, as, st: 2, line: null, neutral });

  test('The power index is offense plus defense, and an average team is zero', () => {
    for (const { year } of SEASONS) {
      const p = powerIndex(season(year));
      check(p.index.every((x, i) => near(x, p.off[i] + p.def[i])), `${year}: parts do not add up`);
      check(near(p.index.reduce((sum, x) => sum + x, 0), 0), `${year}: average is not zero`);
    }
    check(powerIndex([]).index.every((x) => x === 0), 'no results should mean no index');
  });

  test('The power index counts final scores only', () => {
    const games = season(2025, 12), p = powerIndex(games);
    const spreads = games.map((g) => ({ ...g, line: 20 }));
    const live = games.map((g) => (g.st ? g : { ...g, st: 1, hs: 40, as: 0, left: 0.1 }));
    check(same(p.index, powerIndex(spreads).index), 'betting spreads changed it');
    check(same(p.index, powerIndex(live).index), 'games in progress changed it');
    check(same(p.index, powerIndex(games.slice().reverse()).index), 'the order of the games changed it');
  });

  test('The power index credits tougher opponents and road wins, and caps blowouts', () => {
    // Team 0 routs four teams and team 1 loses to them all. Then 2 beats 0 and 3 beats 1 by the same score.
    const past = [4, 5, 6, 7].flatMap((t) => [final(0, t, 30, 10), final(1, t, 10, 30)]);
    const p = powerIndex([...past, final(2, 0, 24, 20), final(3, 1, 24, 20)]);
    check(p.index[2] > p.index[3] + 1, `${p.index[2].toFixed(2)} for beating the best, ${p.index[3].toFixed(2)} for the worst`);
    check(p.schedule[2] > p.schedule[3], 'schedule strength');
    const road = powerIndex([final(0, 1, 20, 24, false), final(2, 3, 24, 20, false)]);
    check(road.index[1] > road.index[2], 'a road win should count for more than a home win');
    check(same(powerIndex([final(0, 1, 27, 3)]).index, powerIndex([final(0, 1, 59, 3)]).index), 'margins past 24 changed it');
  });

  test('The power index picks winners from week 9 on, 2020 to 2025', () => {
    let games = 0, right = 0, loss = 0;
    for (const { year } of SEASONS) {
      const full = season(year);
      for (let week = 9; week <= (year === 2020 ? 17 : 18); week++) {
        const { index } = powerIndex(full.filter((g) => g.week < week));
        for (const g of full.filter((g) => g.week === week && g.hs !== g.as)) {
          const p = homeWinProb({ ...g, st: 0 }, index, false), won = g.hs > g.as;
          games++;
          right += p > 0.5 === won;
          loss -= Math.log(won ? p : 1 - p);
        }
      }
    }
    const share = right / games;
    check(share > 0.62 && loss / games < 0.64, `${share.toFixed(3)} right, log loss ${(loss / games).toFixed(3)}`);
    return `${games} games, ${(100 * share).toFixed(1)}% right, log loss ${(loss / games).toFixed(3)} against 0.693`;
  });

  test('The game list follows the current week', () => {
    const game = (type, week, date, st) => ({ type, week, date, st });
    const at = (games, time) => {
      const g = currentGame(games, Date.parse(time));
      return `${g.type}-${g.week}`;
    };
    const expect = (got, want, when) => check(got === want, `${when}: expected ${want}, got ${got}`);
    // Week 16 ends on Monday night, December 28. Week 17 starts on Thursday, December 31.
    const season = (...st) => [
      game(2, 18, '2027-01-10T05:00Z', st[3]), game(2, 17, '2027-01-05T01:15Z', st[2]),
      game(2, 17, '2027-01-01T01:15Z', st[1]), game(2, 16, '2026-12-29T01:15Z', st[0]),
    ];
    expect(at(season(1, 0, 0, 0), '2026-12-29T03:00Z'), '2-16', 'Monday night game in progress');
    expect(at(season(2, 0, 0, 0), '2026-12-29T05:00Z'), '2-17', 'Monday night game final');
    expect(at(season(2, 2, 0, 0), '2027-01-02T04:00Z'), '2-17', 'Friday of week 17');
    expect(at(season(1, 0, 0, 0), '2027-01-02T04:00Z'), '2-17', 'Friday of week 17, scores saved on Monday');
    expect(at(season(1, 0, 0, 0), '2027-01-06T04:00Z'), '2-18', 'Wednesday of week 18, scores saved in week 16');
    expect(at(season(2, 2, 2, 2), '2027-01-11T12:00Z'), '2-18', 'regular season over');
    const playoffs = [...season(2, 2, 2, 2), game(3, 1, '2027-01-16T21:30Z', 0)];
    expect(at(playoffs, '2027-01-11T12:00Z'), '3-1', 'wild card games scheduled');
    expect(at(playoffs, '2027-03-01T12:00Z'), '3-1', 'nothing left to play');
  });

  test('ESPN responses are read correctly', () => {
    const event = (home, away, status, extra = {}) => ({
      id: 1, date: '2026-12-27T18:00Z', season: { type: 2 }, week: { number: 16 },
      competitions: [
        {
          status,
          competitors: [
            { homeAway: 'home', team: { abbreviation: home }, score: '20' },
            { homeAway: 'away', team: { abbreviation: away }, score: '9' },
          ],
          ...extra,
        },
      ],
    });
    const type = (state, name, completed = false) => ({ state, name, completed, shortDetail: '7:30 - 3rd' });
    const got = parseScoreboard({
      events: [
        event('KC', 'SF', { type: type('post', 'STATUS_FINAL', true) }),
        event('MIN', 'WSH', { period: 3, clock: 450, type: type('in', 'STATUS_IN_PROGRESS') }),
        event('DAL', 'JAX', { type: type('pre', 'STATUS_SCHEDULED') }, { odds: [{ spread: 3 }], timeValid: false }),
        event('CIN', 'BUF', { type: type('post', 'STATUS_CANCELED') }),
        event('TBD', 'TBD', { type: type('pre', 'STATUS_SCHEDULED') }),
      ],
    });
    check(got.length === 3, 'canceled and undecided games should be skipped');
    check(got[0].st === 2 && got[0].hs === 20 && got[0].as === 9 && got[0].left === 0, 'final score');
    check(got[1].st === 1 && near(got[1].left, 0.375) && got[1].clock === '7:30 - 3rd', 'share of a live game left');
    check(got[2].st === 0 && got[2].hs === 0 && got[2].line === -3 && got[2].tbd, 'spread turned into a home margin');
  });

  test('A late lead in a live game counts for more than an early one', () => {
    const rat = new Float64Array(NT), game = { h: 0, a: 1, st: 1, hs: 10, as: 3, line: 0, neutral: false };
    const early = homeWinProb({ ...game, left: 0.9 }, rat, false), late = homeWinProb({ ...game, left: 0.1 }, rat, false);
    check(early > 0.6 && late > 0.9 && late > early, `${early.toFixed(2)} early, ${late.toFixed(2)} late`);
  });

  let failed = 0;
  for (const { name, run } of tests) {
    const li = document.createElement('li');
    let detail = '';
    try {
      detail = run() || '';
    } catch (err) {
      failed++;
      li.className = 'fail';
      detail = err.message;
    }
    li.dataset.mark = li.className ? '✗' : '✓';
    li.textContent = name + (detail ? ` (${detail})` : '');
    document.getElementById('results').append(li);
  }
  document.getElementById('summary').textContent = failed
    ? `${failed} of ${tests.length} tests failed.`
    : `All ${tests.length} tests passed.`;
})();

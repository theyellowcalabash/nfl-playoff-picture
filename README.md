# NFL playoff picture

An interactive playoff picture for the 2026 NFL season. It loads every result so far, simulates the rest of the season 40,000 times, and shows each team's chance of every seed and every playoff round. Pick a winner in any game to see how the odds move.

![The odds table with two what-ifs switched on](docs/screenshot.jpg)

## Run it

Download the repository and open `index.html` in a browser. There is nothing to install or build.

The page loads current scores from ESPN when it opens, and checks again every 90 seconds while games are on. If it can't reach ESPN, it uses the results saved in `js/snapshot.js` and says when they were saved.

## What you can do

- **See the odds** for seeds 1 to 7, winning the division, making the playoffs, and reaching each round. View them by conference, by division, or for teams you star.
- **Build what-ifs.** Pick a winner or a tie in any game, including ones already played, or have a team win or lose out. Each what-if is a switch you can turn on and off.
- **Rank the teams.** The Power index tab orders all 32 by how well they have played this season, with offense, defense and schedule strength.
- **Find the games that matter.** Choose a team to see which games move its chances most, or choose a game to see what it means for a group of teams.

## How it works

1. **Ratings.** Each team gets a point rating from this season's margins and betting spreads.
2. **Game odds.** A game with a posted spread uses the spread. Other games use the two ratings plus 1.7 points for home field. Games in progress use the score and the clock.
3. **Seeding.** Each simulated season is seeded with the [NFL's tiebreakers](https://www.nfl.com/standings/tie-breaking-procedures) and played through the bracket.
4. **What-ifs.** The picked results are forced and the seasons are simulated again with the same random numbers, so the differences come from the picks and not from chance.

The **power index** is separate from the odds. It uses final scores only: each team's points scored and allowed, adjusted for its opponents and home field. Every game counts equally, winning margins are capped at 24, and short records are pulled toward average. A team at +6 has played 6 points a game better than an average team. What-ifs don't change it, and it can disagree with the odds, which also count betting spreads.

The odds do not account for starters resting in week 18, or for injuries after the spreads were posted. The net-touchdowns tiebreaker is skipped, and ties that get that far are settled by a coin toss. A dash means something never happened in the simulations, which is not quite the same as officially eliminated.

## Tests

Open `tests/index.html` in a browser. The tests check that:

- the seeding matches ESPN's final order, 1 to 16, for both conferences in every season from 2020 to 2025
- ratings built from results alone beat a coin flip over the last three weeks of those seasons (64% of 287 games)
- the power index counts only final scores, credits tougher opponents, and picks winners from week 9 on in those seasons (65% of 883 games)
- the simulator fills the bracket correctly, honors what-ifs, and gives the same answer each time

## Files

| Path | What it is |
| --- | --- |
| `index.html`, `css/styles.css` | The page |
| `js/engine.js` | Ratings, power index, tiebreakers and the simulator, with no page code |
| `js/app.js` | Live scores, what-ifs and drawing |
| `js/snapshot.js` | Saved results, used when ESPN can't be reached |
| `scripts/update.sh` | Refreshes the saved results (needs curl and Python 3; use Git Bash on Windows) |
| `scripts/build.py` | Called by `update.sh`; also bundles the page into one file, `nfl-playoff-picture.html` |

For a new season, run `scripts/update.sh 2027`.

## Data

Scores, schedules and spreads come from ESPN's public scoreboard feed. It is undocumented and may change without notice. This project is not affiliated with ESPN or the NFL.

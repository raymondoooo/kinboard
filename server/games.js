// Tidy the titles of school sports games from GoBound feeds.
//
// GoBound's school calendar feeds title every game the same way, away team
// first: "Girls Basketball: Lakeside vs Hillcrest Regional (Varsity)" is a
// game at Hillcrest. On a family calendar that reads as noise; what you want
// to see is where you're going and who you're playing: "V @ Hillcrest
// Regional", or "V vs Hillcrest Regional" for a home game, with the sport as
// the event's icon. The level leads, shortened (V, JV, F), so a player on two
// teams can tell the JV and varsity games apart at a glance in the month grid.
//
// Only GoBound is handled because the away-first order is GoBound's
// convention (checked against each game's location), not a universal one:
// plenty of sources put the home team first, and guessing wrong would send
// someone to the wrong gym.

// Sport: Away vs Home (Level) (Note) — a note such as "(Time TBA)" is kept.
const GAME_RE = /^([^:]{2,40}):\s*(.+?)\s+vs\.?\s+(.+?)(?:\s*\(([^()]{1,30})\))?(?:\s*\(([^()]{1,30})\))?\s*$/i;

// Most specific first: "Field Hockey" before "Hockey", "Softball" before
// "Baseball" (neither contains the other, but keep the habit).
const SPORT_ICONS = [
  [/basketball/i, '🏀'],
  [/soccer/i, '⚽'],
  [/softball/i, '🥎'],
  [/baseball/i, '⚾'],
  [/football/i, '🏈'],
  [/volleyball/i, '🏐'],
  [/field hockey/i, '🏑'],
  [/hockey/i, '🏒'],
  [/lacrosse/i, '🥍'],
  [/tennis/i, '🎾'],
  [/golf/i, '⛳'],
  [/wrestling/i, '🤼'],
  [/swim|diving/i, '🏊'],
  [/cross country|track/i, '🏃'],
  [/bowling/i, '🎳'],
  [/cheer/i, '📣'],
];

function isGoBound(url) {
  try { return /(^|\.)gobound\.com$/i.test(new URL(url).hostname); } catch { return false; }
}

// Short enough to lead a title in a month-grid chip. Unknown levels stay as-is.
const LEVELS = [
  [/^varsity$/i, 'V'],
  [/^(junior varsity|jv)$/i, 'JV'],
  [/^(freshman|freshmen|frosh)$/i, 'F'],
];

function shortLevel(level) {
  const hit = LEVELS.find(([re]) => re.test(level.trim()));
  return hit ? hit[1] : level.trim();
}

function sportIcon(sport) {
  const hit = SPORT_ICONS.find(([re]) => re.test(sport));
  return hit ? hit[1] : '';
}

// Rewrites matching titles in place. "Our" team is the one named in nearly
// every game, which is what a team's subscription is; a feed that mixes
// several schools' games is left alone rather than guessed at. A feed's own
// emoji, if one is set, wins over the sport's.
function tidyGameTitles(events) {
  const parsed = events.map((e) => GAME_RE.exec(e.title));
  const counts = new Map();
  let games = 0;
  for (const m of parsed) {
    if (!m) continue;
    games++;
    for (const team of new Set([m[2].toLowerCase(), m[3].toLowerCase()])) {
      counts.set(team, (counts.get(team) || 0) + 1);
    }
  }
  if (!games) return;
  let ours = null;
  let most = 0;
  for (const [team, n] of counts) if (n > most) { ours = team; most = n; }
  if (most < games * 0.8) return;

  events.forEach((e, i) => {
    const m = parsed[i];
    if (!m) return;
    const [, sport, away, home, level, note] = m;
    let title;
    if (home.toLowerCase() === ours && away.toLowerCase() !== ours) title = `vs ${away}`;
    else if (away.toLowerCase() === ours && home.toLowerCase() !== ours) title = `@ ${home}`;
    else return;
    if (level) title = `${shortLevel(level)} ${title}`;
    if (note) title += ` (${note})`;
    e.title = title;
    if (!e.icon) e.icon = sportIcon(sport);
  });
}

module.exports = { isGoBound, tidyGameTitles, sportIcon, shortLevel };

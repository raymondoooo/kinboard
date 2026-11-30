// node --test   (no dependencies: exercises server/games.js directly)
const test = require('node:test');
const assert = require('node:assert');
const { isGoBound, tidyGameTitles } = require('../server/games');

const ev = (title, icon = '') => ({ title, icon });

test('home and away games read "vs" and "@", with the sport as the icon', () => {
  const events = [
    ev('Girls Basketball: Lakeside vs Hillcrest Regional (Varsity)'),
    ev('Girls Basketball: Maple Grove vs Lakeside (Varsity)'),
    ev('Girls Basketball: Lakeside vs Maple Grove (Varsity)'),
  ];
  tidyGameTitles(events);
  assert.deepStrictEqual(events.map((e) => e.title), ['@ Hillcrest Regional', 'vs Maple Grove', '@ Maple Grove']);
  assert.ok(events.every((e) => e.icon === '🏀'));
});

test('a feed emoji wins over the sport icon; other sports get theirs', () => {
  const soccer = [ev('Boys Soccer: Lakeside vs Pine Ridge (Freshman)'), ev('Boys Soccer: Pine Ridge vs Lakeside (Freshman)', '🦅')];
  tidyGameTitles(soccer);
  assert.deepStrictEqual(soccer.map((e) => e.icon), ['⚽', '🦅']);
  const hockey = [ev('Field Hockey: Lakeside vs Oak Park'), ev('Field Hockey: Oak Park vs Lakeside')];
  tidyGameTitles(hockey);
  assert.ok(hockey.every((e) => e.icon === '🏑'));
});

test('a note after the level, like "(Time TBA)", is kept and does not count as a level', () => {
  const events = [
    ev('Boys Soccer: Lakeside vs Hillcrest (Freshman)'),
    ev('Boys Soccer: TBA vs Lakeside (Freshman) (Time TBA)'),
  ];
  tidyGameTitles(events);
  assert.deepStrictEqual(events.map((e) => e.title), ['@ Hillcrest', 'vs TBA (Time TBA)']);
});

test('the level is kept only when a feed mixes levels', () => {
  const events = [
    ev('Girls Basketball: Lakeside vs Hillcrest (Varsity)'),
    ev('Girls Basketball: Hillcrest vs Lakeside (Junior Varsity)'),
  ];
  tidyGameTitles(events);
  assert.deepStrictEqual(events.map((e) => e.title), ['@ Hillcrest (Varsity)', 'vs Hillcrest (Junior Varsity)']);
});

test('titles that are not games, and feeds of many schools, are left alone', () => {
  const mixed = [
    ev('Girls Basketball: Lakeside vs Hillcrest (Varsity)'),
    ev('Girls Basketball: Hillcrest vs Lakeside (Varsity)'),
    ev('Team photos'),
    ev('Girls Basketball: Practice'),
  ];
  tidyGameTitles(mixed);
  assert.deepStrictEqual(mixed.map((e) => e.title), ['@ Hillcrest', 'vs Hillcrest', 'Team photos', 'Girls Basketball: Practice']);

  // A league-wide calendar has no single team to be "us".
  const league = [
    ev('Boys Soccer: Lakeside vs Hillcrest (Varsity)'),
    ev('Boys Soccer: Maple Grove vs Pine Ridge (Varsity)'),
    ev('Boys Soccer: Oak Park vs Cedar Falls (Varsity)'),
  ];
  const before = league.map((e) => e.title);
  tidyGameTitles(league);
  assert.deepStrictEqual(league.map((e) => e.title), before);
  assert.ok(league.every((e) => e.icon === ''));
});

test('only GoBound links are treated this way', () => {
  assert.ok(isGoBound('https://gobound.com/nj/schools/example/calendar/ical/abc123'));
  assert.ok(isGoBound('https://www.gobound.com/x'));
  assert.ok(!isGoBound('https://example.com/gobound.com.ics'));
  assert.ok(!isGoBound('https://notgobound.com/cal.ics'));
  assert.ok(!isGoBound('not a url'));
});

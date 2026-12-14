// node --test   (boots the real server against a throwaway database)
//
// Covers what would hurt most if it broke: the household login and its rate
// limit, share-link secrets, API key scope and revocation, and the event
// lifecycle. Each server is a child process on a free port with its own temp
// DATA_DIR, so nothing touches a real calendar.
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const PASSWORD = 'test-household-pass';

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// Start a server and return a small client for it. A cookie jar per client
// is enough: the session is a single cookie.
async function startServer(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinboard-test-'));
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
    env: { PATH: process.env.PATH, DATA_DIR: dataDir, PORT: String(port), TZ: 'America/New_York' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  t.after(() => {
    child.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) break;
    } catch { /* not listening yet */ }
    if (i > 100) throw new Error(`server did not start:\n${log}`);
    await new Promise((r) => setTimeout(r, 100));
  }

  const client = () => {
    let cookie = '';
    return async function req(method, url, { body, headers = {} } = {}) {
      const res = await fetch(base + url, {
        method,
        headers: {
          ...(cookie && { cookie }),
          ...(body !== undefined && { 'content-type': 'application/json' }),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
      });
      const set = res.headers.getSetCookie();
      if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
      const text = await res.text();
      let json;
      try { json = JSON.parse(text); } catch { json = undefined; }
      return { status: res.status, text, json };
    };
  };
  return { base, client, log: () => log };
}

async function setUp(srv) {
  const owner = srv.client();
  const r = await owner('POST', '/api/setup', { body: { name: 'Test Family', timeZone: 'America/New_York', password: PASSWORD } });
  assert.strictEqual(r.status, 200, r.text);
  return owner;
}

// A date inside the window GET /api/events returns (a month back to a year ahead).
function soon(days = 7) {
  const d = new Date(Date.now() + days * 86400_000);
  return d.toISOString().slice(0, 10);
}

test('login: the right password signs in, a wrong one does not', async (t) => {
  const srv = await startServer(t);
  await setUp(srv);

  const anon = srv.client();
  assert.strictEqual((await anon('GET', '/api/events')).status, 401);
  assert.strictEqual((await anon('POST', '/api/login', { body: { password: 'not-it' } })).status, 401);
  assert.strictEqual((await anon('GET', '/api/events')).status, 401, 'a failed login must not leave a session behind');

  assert.strictEqual((await anon('POST', '/api/login', { body: { password: PASSWORD } })).status, 200);
  assert.strictEqual((await anon('GET', '/api/events')).status, 200);

  assert.strictEqual((await anon('POST', '/api/setup', { body: { name: 'X', timeZone: 'UTC', password: 'another-pass' } })).status, 409,
    'setup cannot be run again to take over the household');
});

test('login: guesses are rate limited, and X-Forwarded-For does not reset the count', async (t) => {
  const srv = await startServer(t);
  await setUp(srv);
  const anon = srv.client();

  const codes = [];
  for (let i = 0; i < 10; i++) {
    codes.push((await anon('POST', '/api/login', { body: { password: `guess-${i}` } })).status);
  }
  assert.deepStrictEqual(codes, Array(10).fill(401));
  assert.strictEqual((await anon('POST', '/api/login', { body: { password: 'guess-10' } })).status, 429);

  // Without TRUST_PROXY the header must be ignored, or every guess could
  // claim a fresh address.
  const spoofed = await anon('POST', '/api/login', {
    body: { password: PASSWORD },
    headers: { 'x-forwarded-for': '203.0.113.9' },
  });
  assert.strictEqual(spoofed.status, 429);
});

test('events: create, read, edit, delete', async (t) => {
  const srv = await startServer(t);
  const owner = await setUp(srv);
  const date = soon();

  const created = await owner('POST', '/api/events', {
    body: { title: 'Swim lesson', date, startTime: '16:30', endTime: '17:15', allDay: false },
  });
  assert.strictEqual(created.status, 200, created.text);
  const id = created.json.event.uid; // the client shape calls the row id `uid`
  assert.ok(id);

  let list = (await owner('GET', '/api/events')).json.events;
  const ev = list.find((e) => e.uid === id);
  assert.ok(ev, 'new event is listed');
  assert.strictEqual(ev.start, `${date}T16:30:00`);

  const edited = await owner('PATCH', `/api/events/${id}`, { body: { title: 'Swim meet' } });
  assert.strictEqual(edited.status, 200, edited.text);
  list = (await owner('GET', '/api/events')).json.events;
  assert.strictEqual(list.find((e) => e.uid === id).title, 'Swim meet');

  assert.strictEqual((await owner('DELETE', `/api/events/${id}`)).status, 200);
  list = (await owner('GET', '/api/events')).json.events;
  assert.ok(!list.some((e) => e.uid === id), 'deleted event is gone');
  assert.strictEqual((await owner('PATCH', `/api/events/${id}`, { body: { title: 'Ghost' } })).status, 404);
});

test('events: bad input is refused and nobody signed out can write', async (t) => {
  const srv = await startServer(t);
  const owner = await setUp(srv);

  assert.strictEqual((await owner('POST', '/api/events', { body: { title: 'No date' } })).status, 400);
  assert.strictEqual((await owner('POST', '/api/events', { body: { title: 'Bad date', date: '2030-02-30', allDay: true } })).status, 400);
  assert.strictEqual((await owner('POST', '/api/events', { body: { title: 'Bad time', date: soon(), startTime: '25:00' } })).status, 400);

  const anon = srv.client();
  assert.strictEqual((await anon('POST', '/api/events', { body: { title: 'Sneaky', date: soon(), allDay: true } })).status, 401);
  const ok = await owner('POST', '/api/events', { body: { title: 'Real', date: soon(), allDay: true } });
  const id = ok.json.event.uid;
  assert.strictEqual((await anon('PATCH', `/api/events/${id}`, { body: { title: 'Changed' } })).status, 401);
  assert.strictEqual((await anon('DELETE', `/api/events/${id}`)).status, 401);
});

test('share links: the right secret works, a wrong or revoked one gets nothing', async (t) => {
  const srv = await startServer(t);
  const owner = await setUp(srv);
  await owner('POST', '/api/events', { body: { title: 'Piano recital', date: soon(), allDay: true } });

  const share = (await owner('POST', '/api/share/generate')).json;
  const full = (await owner('POST', '/api/share/full/generate')).json;
  assert.ok(share.token && full.fullIcsUrl);
  const fullToken = full.fullIcsUrl.match(/\/all\/([^/]+)\.ics$/)[1];
  assert.notStrictEqual(fullToken, share.token, 'the full feed has its own secret');

  const anon = srv.client();
  const fullFeed = await anon('GET', `/api/calendar/all/${fullToken}.ics`);
  assert.strictEqual(fullFeed.status, 200);
  assert.match(fullFeed.text, /BEGIN:VCALENDAR/);
  assert.match(fullFeed.text, /Piano recital/);
  assert.strictEqual((await anon('GET', `/api/calendar/${share.token}.ics`)).status, 200);
  assert.strictEqual((await anon('GET', `/share/${share.token}`)).status, 200);
  assert.strictEqual((await anon('GET', `/api/share/${share.token}/events`)).status, 200);

  const wrong = 'x'.repeat(share.token.length);
  for (const url of [
    `/api/calendar/${wrong}.ics`,
    `/api/calendar/all/${wrong}.ics`,
    `/api/calendar/all/${share.token}.ics`, // the view-only secret can't open the full feed
    `/share/${wrong}`,
    `/api/share/${wrong}/events`,
  ]) {
    const r = await anon('GET', url);
    assert.strictEqual(r.status, 404, url);
    assert.doesNotMatch(r.text, /Piano recital/, url);
  }

  assert.strictEqual((await owner('POST', '/api/share/revoke')).status, 200);
  assert.strictEqual((await owner('POST', '/api/share/full/revoke')).status, 200);
  assert.strictEqual((await anon('GET', `/api/calendar/${share.token}.ics`)).status, 404);
  assert.strictEqual((await anon('GET', `/api/calendar/all/${fullToken}.ics`)).status, 404);
  assert.strictEqual((await anon('GET', `/share/${share.token}`)).status, 404);

  assert.doesNotMatch(srv.log(), new RegExp(share.token), 'the share secret must not be logged');
  assert.doesNotMatch(srv.log(), new RegExp(fullToken), 'the full-feed secret must not be logged');
});

test('API keys: read and write events, but cannot manage keys or the password', async (t) => {
  const srv = await startServer(t);
  const owner = await setUp(srv);

  assert.strictEqual((await owner('POST', '/api/keys', { body: {} })).status, 400, 'a key needs a name');
  const made = await owner('POST', '/api/keys', { body: { name: 'Wall tablet' } });
  assert.strictEqual(made.status, 200, made.text);
  const { id, key } = made.json;
  assert.match(key, /^kb_[A-Za-z0-9_-]{40,}$/);

  const listed = (await owner('GET', '/api/keys')).json;
  assert.strictEqual(listed.length, 1);
  assert.strictEqual(listed[0].name, 'Wall tablet');
  assert.ok(!JSON.stringify(listed).includes(key), 'the key itself is shown once, never listed');

  const bot = srv.client();
  const bearer = { authorization: `Bearer ${key}` };
  assert.strictEqual((await bot('GET', '/api/events', { headers: bearer })).status, 200);
  const made2 = await bot('POST', '/api/events', { headers: bearer, body: { title: 'From a script', date: soon(), allDay: true } });
  assert.strictEqual(made2.status, 200, made2.text);

  assert.strictEqual((await bot('GET', '/api/keys', { headers: bearer })).status, 401);
  assert.strictEqual((await bot('POST', '/api/keys', { headers: bearer, body: { name: 'Another' } })).status, 401);
  assert.strictEqual((await bot('DELETE', `/api/keys/${id}`, { headers: bearer })).status, 401);
  assert.strictEqual((await bot('POST', '/api/account/password', {
    headers: bearer, body: { currentPassword: PASSWORD, newPassword: 'taken-over' },
  })).status, 401);

  // A request carrying a key is judged on the key alone, even with a valid session.
  assert.strictEqual((await owner('GET', '/api/events', { headers: { authorization: 'Bearer kb_not-a-real-key' } })).status, 401);
  assert.strictEqual((await bot('GET', '/api/events', { headers: { authorization: 'Bearer kb_not-a-real-key' } })).status, 401);

  assert.strictEqual((await owner('DELETE', `/api/keys/${id}`)).status, 200);
  assert.strictEqual((await bot('GET', '/api/events', { headers: bearer })).status, 401, 'a revoked key stops working');
  assert.strictEqual((await owner('DELETE', `/api/keys/${id}`)).status, 404);
  assert.ok(!srv.log().includes(key), 'the key must not be logged');
});

test('feeds: a link is tried before it is saved, and a bad one says why', async (t) => {
  const srv = await startServer(t);
  const owner = await setUp(srv);

  const soonIcs = soon().replace(/-/g, '');
  const pages = {
    '/team.ics': [200, 'text/calendar', `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:g1\r\nDTSTART:${soonIcs}T220000Z\r\nDTEND:${soonIcs}T233000Z\r\nSUMMARY:Varsity game\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`],
    '/schedule': [200, 'text/html', '<!DOCTYPE html><html><head><title>Team schedule</title></head><body>Games</body></html>'],
    '/notes.txt': [200, 'text/plain', 'just some text'],
    '/blocked': [403, 'text/html', '<html><body>403 Forbidden</body></html>'],
    '/gone.ics': [404, 'text/plain', 'not found'],
  };
  const http = require('node:http');
  const feedSrv = http.createServer((req, res) => {
    const [status, type, body] = pages[req.url] || [404, 'text/plain', ''];
    res.writeHead(status, { 'content-type': type });
    res.end(body);
  });
  await new Promise((r) => feedSrv.listen(0, '127.0.0.1', r));
  t.after(() => feedSrv.close());
  const at = (p) => `http://127.0.0.1:${feedSrv.address().port}${p}`;

  const add = (url) => owner('POST', '/api/feeds', { body: { url, label: 'Team' } });
  const cases = [
    ['/schedule', /web page, not a calendar feed/],
    ['/notes.txt', /doesn't return a calendar/],
    ['/blocked', /refused Kinboard \(HTTP 403\)/],
    ['/gone.ics', /no calendar at that address \(HTTP 404\)/],
  ];
  for (const [p, why] of cases) {
    const r = await add(at(p));
    assert.strictEqual(r.status, 422, p);
    assert.match(r.json.error, why, p);
  }
  assert.strictEqual((await owner('GET', '/api/feeds')).json.feeds.length, 0, 'nothing bad was saved');

  const good = await add(at('/team.ics'));
  assert.strictEqual(good.status, 200, good.text);
  const id = good.json.feed.id;
  const events = (await owner('GET', '/api/events')).json.events;
  assert.ok(events.some((e) => e.title === 'Varsity game'), 'the feed shows on the calendar');

  // Changing the link is checked too; a failed change keeps the old link.
  const bad = await owner('PATCH', `/api/feeds/${id}`, { body: { url: at('/schedule') } });
  assert.strictEqual(bad.status, 422);
  assert.match(bad.json.error, /^Link not changed: /);
  assert.strictEqual((await owner('GET', '/api/feeds')).json.feeds[0].url, at('/team.ics'));

  // Saving other fields doesn't re-check an unchanged link, even if its site
  // is down right now.
  pages['/team.ics'][0] = 503;
  const renamed = await owner('PATCH', `/api/feeds/${id}`, { body: { url: at('/team.ics'), label: 'Varsity' } });
  assert.strictEqual(renamed.status, 200, renamed.text);
  pages['/team.ics'][0] = 200;

  // webcal:// is how calendar apps hand out subscribe links.
  const webcal = await add(at('/team.ics').replace(/^http:/, 'webcal:'));
  assert.strictEqual(webcal.status, 422, 'webcal becomes https, which this plain-HTTP test server cannot answer');
  assert.match(webcal.json.error, /could not reach|refused|error/);
});

test('feeds: cancelled events are marked, and any event can be hidden and unhidden', async (t) => {
  const srv = await startServer(t);
  const owner = await setUp(srv);

  const day = soon().replace(/-/g, '');
  const vevent = (uid, summary, extra = '') =>
    `BEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART:${day}T220000Z\r\nDTEND:${day}T233000Z\r\nSUMMARY:${summary}\r\n${extra}END:VEVENT\r\n`;
  let body = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\n' +
    vevent('a', 'CANCELLED - Team game vs Hillcrest') +
    vevent('b', 'Team game vs Oak Park', 'STATUS:CANCELLED\r\n') +
    vevent('c', 'Team game vs Pine Ridge (Postponed)') +
    vevent('d', 'Team game vs Maple Grove') +
    'END:VCALENDAR\r\n';
  const http = require('node:http');
  const feedSrv = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/calendar' }); res.end(body); });
  await new Promise((r) => feedSrv.listen(0, '127.0.0.1', r));
  t.after(() => feedSrv.close());

  const added = await owner('POST', '/api/feeds', { body: { url: `http://127.0.0.1:${feedSrv.address().port}/t.ics`, label: 'Team' } });
  assert.strictEqual(added.status, 200, added.text);
  const feedId = added.json.feed.id;
  const feedEvents = async () => (await owner('GET', '/api/events')).json.events.filter((e) => e.feedId === feedId);

  const byTitle = Object.fromEntries((await feedEvents()).map((e) => [e.title, e]));
  assert.strictEqual(byTitle['Team game vs Hillcrest'].status, 'cancelled', 'the word comes out of the title');
  assert.strictEqual(byTitle['Team game vs Oak Park'].status, 'cancelled');
  assert.strictEqual(byTitle['Team game vs Pine Ridge'].status, 'postponed');
  assert.strictEqual(byTitle['Team game vs Maple Grove'].status, undefined);

  // Hide one; it goes, the others stay.
  const target = byTitle['Team game vs Maple Grove'];
  const hid = await owner('POST', `/api/feeds/${feedId}/hidden`, { body: { uid: target.uid, start: target.start, title: target.title } });
  assert.strictEqual(hid.status, 200, hid.text);
  assert.ok(!(await feedEvents()).some((e) => e.title === 'Team game vs Maple Grove'));
  assert.strictEqual((await feedEvents()).length, 3);

  // An event of another feed can't be hidden through this one.
  const wrong = await owner('POST', `/api/feeds/${feedId}/hidden`, { body: { uid: 'fsomething-else', start: target.start } });
  assert.strictEqual(wrong.status, 400);

  // Settings lists it, and Unhide brings it back.
  const listed = (await owner('GET', '/api/feeds')).json.feeds[0].hidden;
  assert.strictEqual(listed.length, 1);
  assert.strictEqual(listed[0].title, 'Team game vs Maple Grove');
  assert.strictEqual((await owner('DELETE', `/api/feeds/${feedId}/hidden/${listed[0].id}`)).status, 200);
  assert.ok((await feedEvents()).some((e) => e.title === 'Team game vs Maple Grove'));

  // Hidden again, then the source moves the game: it shows again at its new time.
  await owner('POST', `/api/feeds/${feedId}/hidden`, { body: { uid: target.uid, start: target.start, title: target.title } });
  body = body.replace(`UID:d\r\nDTSTART:${day}T220000Z\r\nDTEND:${day}T233000Z`, `UID:d\r\nDTSTART:${day}T200000Z\r\nDTEND:${day}T213000Z`);
  const r = await owner('PATCH', `/api/feeds/${feedId}`, { body: { url: `http://127.0.0.1:${feedSrv.address().port}/t2.ics` } });
  assert.strictEqual(r.status, 200, r.text); // a new link drops the cached copy, standing in for the cache running out
  const moved = (await feedEvents()).find((e) => e.title === 'Team game vs Maple Grove');
  assert.ok(moved, 'a moved event is a change worth seeing');
  assert.notStrictEqual(moved.start, target.start);

  // Hidden events go with their feed.
  assert.strictEqual((await owner('DELETE', `/api/feeds/${feedId}`)).status, 200);
  assert.strictEqual((await owner('GET', '/api/feeds')).json.feeds.length, 0);
});

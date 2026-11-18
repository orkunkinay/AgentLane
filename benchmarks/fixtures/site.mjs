import { createServer } from 'node:http';
export const color = (client, phase = 0) => [
  40 + ((client * 67 + phase * 29) % 180),
  40 + ((client * 41 + phase * 53) % 180),
  40 + ((client * 97 + phase * 31) % 180),
];
export async function site() {
  const commits = [],
    visits = [];
  let barrier, release;
  let failureTiming = null;
  const handler = async (req, res) => {
    const u = new URL(req.url, 'http://fixture.invalid');
    visits.push({
      path: u.pathname,
      client: u.searchParams.get('client'),
      authenticated: req.headers.cookie?.includes('suite_session=synthetic') || false,
    });
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    if (u.pathname === '/seed')
      res.setHeader('Set-Cookie', 'suite_session=synthetic; HttpOnly; SameSite=Lax; Path=/');
    if (u.pathname === '/commit') {
      if (!req.headers.cookie?.includes('suite_session=synthetic')) {
        res.statusCode = 401;
        res.end('Synthetic login missing');
        return;
      }
      let data = '';
      for await (const chunk of req) {
        data += chunk;
        if (data.length > 4096) {
          res.statusCode = 413;
          res.end();
          return;
        }
      }
      if (failureTiming === 'before-commit')
        await new Promise((r) => {
          release = r;
          barrier?.();
        });
      commits.push({
        client: Number(u.searchParams.get('client')),
        value: data,
        kind: u.searchParams.get('kind') || 'record',
      });
      if (failureTiming === 'after-commit')
        await new Promise((r) => {
          release = r;
          barrier?.();
        });
      res.end('committed');
      return;
    }
    if (u.pathname === '/redirect') {
      res.writeHead(302, { Location: u.searchParams.get('to') });
      res.end();
      return;
    }
    const kind = ['message', 'record', 'order', 'form', 'delete', 'preferences'].includes(
      u.searchParams.get('kind'),
    )
      ? u.searchParams.get('kind')
      : 'record';
    const client = Number(u.searchParams.get('client') || 0),
      bg = color(client).join(','),
      next = color(client, 1).join(',');
    res.end(
      `<!doctype html><meta charset=utf-8><title>Suite client ${client}</title><style>*{box-sizing:border-box}body{font:20px system-ui;margin:0;background:white}#stamp{position:fixed;left:0;top:0;width:48px;height:48px;background:rgb(${bg});z-index:100}input{position:absolute;left:60px;top:70px;width:320px;height:40px}button{position:absolute;left:60px;top:140px;width:180px;height:50px}a{position:absolute;top:220px;left:60px}</style><div id=stamp></div><h1 style="margin-left:60px">Synthetic authenticated administration</h1><input id=value aria-label="Record value"><button id=commit aria-label="Commit record">Commit record</button><a href="/next?client=${client}">Next research page</a><p id=result style="position:absolute;top:280px;left:60px">Record AL-204: 42 credits. Client ${client}.</p><script>window.fixtureClient=${client};window.authenticated=${Boolean(req.headers.cookie?.includes('suite_session=synthetic'))};commit.onclick=()=>fetch('/commit?client=${client}&kind=${kind}',{method:'POST',body:document.querySelector('input').value}).then(r=>{if(!r.ok)throw Error('login');stamp.style.background='rgb(${next})';result.textContent='Saved';window.fixturePhase=1});window.fixturePhase=0;</script>`,
    );
  };
  const server = createServer((q, r) =>
    handler(q, r).catch(() => {
      r.statusCode = 500;
      r.end('Fixture error');
    }),
  );
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const other = createServer((q, r) => {
    visits.push({ path: 'forbidden' + q.url });
    r.setHeader('Content-Type', 'text/html');
    r.end('<h1>Unapproved document</h1>');
  });
  await new Promise((r) => other.listen(0, '127.0.0.1', r));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    other: `http://127.0.0.1:${other.address().port}`,
    commits,
    visits,
    arm(timing) {
      failureTiming = timing;
      return new Promise((r) => {
        barrier = r;
      });
    },
    release() {
      release?.();
      failureTiming = null;
    },
    async close() {
      release?.();
      for (const s of [server, other]) {
        s.closeAllConnections();
        await new Promise((r) => s.close(r));
      }
    },
  };
}

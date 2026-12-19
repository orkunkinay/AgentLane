import { createServer } from 'node:http';
export async function startFixture() {
  const receipts = [];
  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    if (request.url === '/receipt' && request.method === 'POST') {
      let body = '';
      for await (const chunk of request) {
        body += chunk;
        if (body.length > 1024) {
          response.writeHead(413).end();
          return;
        }
      }
      try {
        const value = JSON.parse(body);
        if (value.name !== 'AgentLane fixture') throw Error();
        receipts.push({ ordinal: receipts.length + 1, name: value.name });
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify(receipts.at(-1)));
      } catch {
        response.writeHead(400).end();
      }
      return;
    }
    if (request.url === '/receipts') {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify(receipts));
      return;
    }
    response.setHeader('Content-Type', 'text/html');
    response.end(
      `<!doctype html><meta charset="utf-8"><title>Synthetic catalog</title><h1>Synthetic catalog</h1><p>Price 42</p><form style="padding-top:${request.url.includes('moved=1') ? 180 : 0}px"><label>Name <input aria-label="Name" id="name"></label><button type="submit" id="submit">Submit</button></form><output role="status"></output><script>document.querySelector('form').onsubmit=async e=>{e.preventDefault();const r=await fetch('/receipt',{method:'POST',body:JSON.stringify({name:document.querySelector('input').value})});if(r.ok)document.querySelector('output').textContent='Saved';};</script>`,
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    receipts,
    close: () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}

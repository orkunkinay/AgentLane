import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

// A complete request can commit after the tab or client disappears. Keep
// accepting work separate from recording the independently observed effect.
export function createCommitWitness(page, commitDelayMs = 0) {
  const commits = [];
  const pending = [];
  let authenticatedRequests = 0;
  let rejectedRequests = 0;
  const server = createServer((req, res) => {
    if (req.url === '/seed')
      res.setHeader('Set-Cookie', 'fixture=synthetic; HttpOnly; SameSite=Lax; Path=/');
    if (req.url !== '/commit') {
      res.setHeader('Content-Type', 'text/html');
      res.end(page);
      return;
    }
    const cookie = req.headers.cookie?.split(';').some((s) => s.trim() === 'fixture=synthetic');
    if (req.method !== 'POST' || !cookie) {
      rejectedRequests++;
      res.writeHead(req.method === 'POST' ? 401 : 405).end();
      req.resume();
      return;
    }
    authenticatedRequests++;
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      // Bound even a malformed local request. Expected values are short ASCII.
      if (data.length <= 256) data += chunk.slice(0, 257);
    });
    req.on('end', () => {
      if (data.length > 256) {
        rejectedRequests++;
        res.writeHead(413).end();
        return;
      }
      const commit = () => {
        commits.push(data);
        if (!res.destroyed) res.end('ok');
      };
      if (!commitDelayMs) return commit();
      pending.push(delay(commitDelayMs).then(commit));
    });
  });
  return {
    server,
    commits,
    async close() {
      // Close after browser shutdown. Bound incomplete uploads, but let every
      // already accepted body finish its synthetic save, even without a peer.
      await new Promise((done) => {
        const timeout = setTimeout(() => server.closeAllConnections(), 1000);
        server.close(() => {
          clearTimeout(timeout);
          done();
        });
      });
      await Promise.all(pending);
      return { authenticatedRequests, rejectedRequests, authenticatedCommits: commits.length };
    },
  };
}

// The document reports its own path separately from the text sent by the client.
// Include the cohort even when two consecutive trials have the same client count.
export function writerAssignment(cohort, client, round) {
  const path = `/agent/${cohort}/${client}/${round}`;
  const text = `c${cohort}-agent${client}-round${round}`;
  return { path, text, receipt: JSON.stringify([path, text]) };
}

// Keep observed body values out of reports, including on a wrong target.
export function compareCommits(expected, commits) {
  const known = new Set(expected);
  const missing = new Set(expected);
  let duplicate = 0;
  let unexpected = 0;
  for (const value of commits) {
    if (!known.has(value)) unexpected++;
    else if (!missing.delete(value)) duplicate++;
  }
  return { missing: missing.size, duplicate, unexpected };
}

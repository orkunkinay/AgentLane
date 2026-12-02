// Test-only relying party and authenticator in the disposable setup profile.
// This helper is never included in the extension or its native host.
import assert from 'node:assert/strict';
import { randomBytes, createHash, createPublicKey, verify } from 'node:crypto';

export async function verifyDisposablePasskey(context, page) {
  const origin = new URL(page.url()).origin,
    rp = new URL(origin).hostname;
  if (!['localhost', '127.0.0.1'].includes(rp)) throw Error('Expected a loopback fixture.');
  const cd = await context.newCDPSession(page);
  let id;
  try {
    await cd.send('WebAuthn.enable', { enableUI: false });
    const auth = await cd.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    id = auth.authenticatorId;
    const challenge = () => Array.from(randomBytes(32));
    const registration = challenge(),
      assertion = challenge();
    const proof = await page.evaluate(
      async ({ registration, assertion, rp }) => {
        const bytes = (b) => Array.from(new Uint8Array(b));
        const key = await navigator.credentials.create({
          publicKey: {
            challenge: new Uint8Array(registration),
            rp: { id: rp, name: 'AgentLane disposable fixture' },
            user: { id: new Uint8Array([1]), name: 'fixture', displayName: 'Fixture' },
            pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
            authenticatorSelection: { userVerification: 'required' },
            timeout: 5000,
          },
        });
        const result = await navigator.credentials.get({
          publicKey: {
            challenge: new Uint8Array(assertion),
            rpId: rp,
            allowCredentials: [{ type: 'public-key', id: key.rawId }],
            userVerification: 'required',
            timeout: 5000,
          },
        });
        return {
          sameKey: result.id === key.id,
          publicKey: bytes(key.response.getPublicKey()),
          registration: bytes(key.response.clientDataJSON),
          data: bytes(result.response.clientDataJSON),
          auth: bytes(result.response.authenticatorData),
          signature: bytes(result.response.signature),
        };
      },
      { registration, assertion, rp },
    );
    for (const [bytes, type, expected] of [
      [proof.registration, 'webauthn.create', registration],
      [proof.data, 'webauthn.get', assertion],
    ]) {
      const data = JSON.parse(Buffer.from(bytes));
      assert.equal(data.type, type);
      assert.equal(data.origin, origin);
      assert.equal(data.challenge, Buffer.from(expected).toString('base64url'));
    }
    const authenticator = Buffer.from(proof.auth);
    assert.ok(proof.sameKey);
    assert.deepEqual(authenticator.subarray(0, 32), createHash('sha256').update(rp).digest());
    assert.equal(authenticator[32] & 5, 5);
    const signed = Buffer.concat([
      authenticator,
      createHash('sha256').update(Buffer.from(proof.data)).digest(),
    ]);
    assert.ok(
      verify(
        'sha256',
        signed,
        createPublicKey({ key: Buffer.from(proof.publicKey), format: 'der', type: 'spki' }),
        Buffer.from(proof.signature),
      ),
    );
  } finally {
    try {
      if (id) await cd.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId: id });
    } finally {
      await cd.detach();
    }
  }
}

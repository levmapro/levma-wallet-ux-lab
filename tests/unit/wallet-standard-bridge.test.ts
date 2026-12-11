import { createPublicKey, verify } from 'node:crypto';
import { ReadonlyWalletAccount } from '@wallet-standard/wallet';
import { describe, expect, it } from 'vitest';
import { SignatureRejectedError } from '../../src/index.js';
import {
  createSyntheticWallet,
  type FixtureOptions,
} from '../../src/internal/wallet-standard/bridge.js';
import { signingFixture } from '../../src/internal/wallet-standard/fixtures.js';

function decodeBase58(address: string): Buffer {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let value = 0n;
  for (const char of address) {
    const digit = alphabet.indexOf(char);
    if (digit < 0) throw new Error('Invalid base58 digit');
    value = value * 58n + BigInt(digit);
  }
  const bytes: number[] = [];
  while (value > 0) {
    bytes.unshift(Number(value % 256n));
    value /= 256n;
  }
  return Buffer.concat([
    Buffer.alloc(address.match(/^1*/)?.[0].length ?? 0),
    Buffer.from(bytes),
  ]);
}

function walletFixture(outcomes: FixtureOptions['outcomes'] = []) {
  const fixture = createSyntheticWallet({ outcomes });
  const { wallet } = fixture;
  return {
    fixture,
    wallet,
    connect: wallet.features['standard:connect'].connect,
    disconnect: wallet.features['standard:disconnect'].disconnect,
    on: wallet.features['standard:events'].on,
    sign: wallet.features['solana:signMessage'].signMessage,
  };
}

const alice = signingFixture('alice');
const bob = signingFixture('bob');

describe('public signing fixtures', () => {
  it.each(['alice', 'bob'] as const)(
    'verifies the %s public vector and address independently',
    (id) => {
      const fixture = signingFixture(id);
      const der = Buffer.concat([
        Buffer.from('302a300506032b6570032100', 'hex'),
        fixture.publicKey,
      ]);
      const key = createPublicKey({ format: 'der', type: 'spki', key: der });
      expect(fixture.publicKey).toHaveLength(32);
      expect(fixture.signature).toHaveLength(64);
      expect(decodeBase58(fixture.address)).toEqual(
        Buffer.from(fixture.publicKey),
      );
      expect(verify(null, fixture.message, key, fixture.signature)).toBe(true);
      expect(
        verify(null, Buffer.from('different message'), key, fixture.signature),
      ).toBe(false);
      expect(fixture.message).toEqual(
        id === 'alice' ? bob.message : alice.message,
      );
      expect(alice.address).not.toBe(bob.address);
    },
  );

  it('copies public fixtures, account properties, and signing outputs', async () => {
    const { fixture, connect, sign } = walletFixture(['alice', 'alice']);
    try {
      const copy = signingFixture('alice');
      copy.publicKey.fill(0);
      copy.signature.fill(0);
      copy.message.fill(0);
      const {
        accounts: [account],
      } = await connect();
      const publicKey = account.publicKey as Uint8Array;
      publicKey.fill(0);
      const [first] = await sign({ account, message: alice.message });
      first.signature.fill(0);
      first.signedMessage.fill(0);
      const [second] = await sign({ account, message: alice.message });
      expect(account.publicKey).toEqual(alice.publicKey);
      expect(second).toEqual({
        signature: alice.signature,
        signedMessage: alice.message,
        signatureType: 'ed25519',
      });
    } finally {
      await fixture.dispose();
    }
  });
});

describe('Wallet Standard fixture', () => {
  it('advertises the supported wallet, feature, and account versions only', async () => {
    const { fixture, wallet, connect } = walletFixture();
    try {
      expect(wallet.version).toBe('1.0.0');
      expect(wallet.chains).toEqual(['solana:localnet']);
      expect(
        Object.fromEntries(
          Object.entries(wallet.features).map(([name, value]) => [
            name,
            value.version,
          ]),
        ),
      ).toEqual({
        'standard:connect': '1.0.0',
        'standard:disconnect': '1.0.0',
        'standard:events': '1.0.0',
        'solana:signMessage': '1.1.0',
      });
      const {
        accounts: [account],
      } = await connect();
      expect(account.chains).toEqual(wallet.chains);
      expect(account.features).toEqual(['solana:signMessage']);
    } finally {
      await fixture.dispose();
    }
  });

  it('preserves grants on disconnect, supports silent reconnect, and withdraws explicitly', async () => {
    const { fixture, wallet, connect, disconnect, sign } = walletFixture([
      'alice',
    ]);
    try {
      await expect(connect({ silent: true })).resolves.toEqual({
        accounts: [],
      });
      expect(fixture.inspect().history).toEqual([]);
      const {
        accounts: [account],
      } = await connect();
      await disconnect();
      expect(wallet.accounts[0]).toBe(account);
      expect(fixture.inspect()).toMatchObject({
        authorized: 'alice',
        sessionAccount: null,
        notifications: [[alice.address]],
      });
      await expect(
        sign({ account, message: alice.message }),
      ).rejects.toMatchObject({ code: 'DISCONNECTED' });
      await expect(connect({ silent: true })).resolves.toEqual({
        accounts: [account],
      });
      await expect(
        sign({ account, message: alice.message }),
      ).resolves.toMatchObject([{ signature: alice.signature }]);
      fixture.withdrawAuthorization();
      expect(fixture.inspect()).toMatchObject({
        authorized: null,
        sessionAccount: null,
        notifications: [[alice.address], []],
      });
      await expect(connect({ silent: true })).resolves.toEqual({
        accounts: [],
      });
    } finally {
      await fixture.dispose();
    }
  });

  it('publishes ordered committed snapshots and contains listener failures and reentrant transitions', async () => {
    const { fixture, wallet, connect, on } = walletFixture();
    try {
      const reentrant: unknown[] = [];
      const observations: unknown[] = [];
      on('change', () => {
        throw new Error('listener failure');
      });
      on('change', async () => {
        throw new Error('async listener failure');
      });
      const off = on('change', ({ accounts }) => {
        observations.push([
          accounts === wallet.accounts,
          fixture.inspect().history.at(-1)?.sequence,
          accounts![0]?.address ?? null,
        ]);
        try {
          fixture.withdrawAuthorization();
        } catch (error) {
          reentrant.push(error);
        }
      });
      await connect();
      expect(fixture.switchAccount('invalid')).toBe('unknown-account');
      expect(fixture.switchAccount('bob')).toBe('switched');
      expect(fixture.switchAccount('bob')).toBe('unchanged');
      fixture.withdrawAuthorization();
      off();
      off();
      await connect();
      expect(observations).toEqual([
        [true, 1, alice.address],
        [true, 2, bob.address],
        [true, 3, null],
      ]);
      expect(reentrant).toEqual([
        expect.objectContaining({ code: 'REENTRANT' }),
        expect.objectContaining({ code: 'REENTRANT' }),
        expect.objectContaining({ code: 'REENTRANT' }),
      ]);
    } finally {
      await fixture.dispose();
    }
  });

  it('rejects stale, forged, and cross-instance accounts without consuming a signing outcome', async () => {
    const { fixture, wallet, connect, sign } = walletFixture(['bob']);
    const other = walletFixture();
    try {
      const {
        accounts: [previous],
      } = await connect();
      fixture.switchAccount('bob');
      const [current] = wallet.accounts;
      const foreign = (await other.connect()).accounts[0];
      other.fixture.switchAccount('bob');
      for (const account of [
        previous,
        new ReadonlyWalletAccount(current),
        foreign,
        other.wallet.accounts[0],
      ]) {
        await expect(
          sign({ account, message: bob.message }),
        ).rejects.toMatchObject({ code: 'UNAUTHORIZED_ACCOUNT' });
      }
      expect(
        fixture
          .inspect()
          .calls.map(({ requestedAddress, admittedAccount }) => [
            requestedAddress,
            admittedAccount,
          ]),
      ).toEqual([
        [alice.address, null],
        [bob.address, null],
        [alice.address, null],
        [bob.address, null],
      ]);
      expect(
        fixture.inspect().history.map(({ operation }) => operation),
      ).toEqual(['connect', 'switchAccount']);
      await expect(
        sign({ account: current, message: bob.message }),
      ).resolves.toMatchObject([{ signature: bob.signature }]);
    } finally {
      await Promise.all([fixture.dispose(), other.fixture.dispose()]);
    }
  });

  it('rejects unsupported messages and cardinalities before admission and preserves user rejection', async () => {
    const { fixture, connect, sign } = walletFixture(['reject', 'alice']);
    try {
      const {
        accounts: [account],
      } = await connect();
      const input = { account, message: alice.message };
      await expect(sign()).rejects.toMatchObject({
        code: 'UNSUPPORTED_INPUT_COUNT',
      });
      await expect(sign(input, input)).rejects.toMatchObject({
        code: 'UNSUPPORTED_INPUT_COUNT',
      });
      await expect(
        sign({ account, message: new Uint8Array([99]) }),
      ).rejects.toMatchObject({ code: 'UNSUPPORTED_MESSAGE' });
      expect(
        fixture.inspect().history.map(({ operation }) => operation),
      ).toEqual(['connect']);
      expect(
        fixture
          .inspect()
          .calls.every(({ admittedAccount }) => admittedAccount === null),
      ).toBe(true);
      await expect(sign(input)).rejects.toBeInstanceOf(SignatureRejectedError);
      await expect(sign(input)).resolves.toMatchObject([
        { signature: alice.signature },
      ]);
    } finally {
      await fixture.dispose();
    }
  });

  it('rejects a mock approval that belongs to a different signing fixture', async () => {
    const { fixture, connect, sign } = walletFixture(['bob']);
    try {
      const {
        accounts: [account],
      } = await connect();
      await expect(
        sign({ account, message: alice.message }),
      ).rejects.toMatchObject({ code: 'FIXTURE_MISMATCH' });
    } finally {
      await fixture.dispose();
    }
  });

  it('delivers independently held responses with the original account and message after a switch', async () => {
    const { fixture, wallet, connect, sign } = walletFixture(['alice', 'bob']);
    try {
      const {
        accounts: [first],
      } = await connect();
      const reservation = fixture.holdNextSign();
      const payload = new Uint8Array(alice.message);
      const before = sign({ account: first, message: payload });
      payload.fill(0);
      const old = await reservation.waitForAdmission();
      fixture.switchAccount('bob');
      const next = fixture.holdNextSign();
      const after = sign({ account: wallet.accounts[0], message: bob.message });
      const current = await next.waitForAdmission();
      expect(current.callId).not.toBe(old.callId);
      expect(fixture.inspect().heldCount).toBe(2);

      current.release();
      await expect(after).resolves.toMatchObject([
        { signature: bob.signature },
      ]);
      expect(fixture.inspect().heldCount).toBe(1);
      old.release();
      await expect(before).resolves.toMatchObject([
        { signature: alice.signature, signedMessage: alice.message },
      ]);
      expect(
        fixture
          .inspect()
          .calls.map(({ admittedAccount, mockSequence, delivery }) => [
            admittedAccount,
            mockSequence,
            delivery,
          ]),
      ).toEqual([
        ['alice', 2, 'delivered'],
        ['bob', 4, 'delivered'],
      ]);
    } finally {
      await fixture.dispose();
    }
  });

  it('cancels a held response and an unused reservation and resets the disposed fixture', async () => {
    const { fixture, connect, on, sign } = walletFixture(['alice']);
    const {
      accounts: [account],
    } = await connect();
    on('change', () => {});
    const next = fixture.holdNextSign();
    const held = expect(
      sign({ account, message: alice.message }),
    ).rejects.toMatchObject({ code: 'DISPOSED' });
    await next.waitForAdmission();
    const unused = expect(
      fixture.holdNextSign().waitForAdmission(),
    ).rejects.toMatchObject({ code: 'DISPOSED' });
    await fixture.dispose();
    await Promise.all([held, unused]);
    expect(fixture.inspect()).toMatchObject({
      authorized: null,
      disposed: true,
      heldCount: 0,
      reserved: false,
      listenerCount: 0,
      history: [],
      calls: [{ outcome: 'approved', delivery: 'cancelled' }],
    });
  });
});

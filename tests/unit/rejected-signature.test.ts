import { afterEach, describe, expect, it, vi } from 'vitest';
import { rejectingWallet } from '../../src/adapters/rejecting-wallet.js';
import { rejectedSignatureScenario } from '../../src/index.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('rejected signature scenario', () => {
  it('sends the exact synthetic message once and reports the wallet rejection', async () => {
    const signMessage = vi.spyOn(rejectingWallet, 'signMessage');
    const expectedMessage = new TextEncoder().encode(
      'LevMa Wallet UX Lab test message',
    );

    expect(rejectedSignatureScenario.id).toBe('rejected-signature');
    await expect(rejectedSignatureScenario.run()).resolves.toBe('rejected');
    expect(signMessage).toHaveBeenCalledExactlyOnceWith(expectedMessage);
  });

  it('propagates unexpected wallet errors unchanged', async () => {
    const failure = new Error('Synthetic wallet failure');
    vi.spyOn(rejectingWallet, 'signMessage').mockRejectedValue(failure);

    await expect(rejectedSignatureScenario.run()).rejects.toBe(failure);
  });

  it('fails if the wallet unexpectedly returns a signature', async () => {
    vi.spyOn(rejectingWallet, 'signMessage').mockResolvedValue(
      new Uint8Array(64),
    );

    await expect(rejectedSignatureScenario.run()).rejects.toThrow(
      'Expected the wallet to reject the signature request.',
    );
  });
});

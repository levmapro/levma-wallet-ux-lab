import type { Scenario } from '../core/scenario.js';
import {
  type MessageSigner,
  SignatureRejectedError,
} from '../wallet/message-signer.js';

export function createRejectedSignatureScenario(
  wallet: MessageSigner,
): Scenario<'rejected'> {
  return {
    id: 'rejected-signature',
    async run() {
      const message = new TextEncoder().encode(
        'LevMa Wallet UX Lab test message',
      );

      try {
        await wallet.signMessage(message);
      } catch (error) {
        if (error instanceof SignatureRejectedError) {
          return 'rejected';
        }

        throw error;
      }

      throw new Error('Expected the wallet to reject the signature request.');
    },
  };
}

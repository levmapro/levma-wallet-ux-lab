import { rejectingWallet } from './adapters/rejecting-wallet.js';
import { createRejectedSignatureScenario } from './scenarios/rejected-signature.js';

export const rejectedSignatureScenario =
  createRejectedSignatureScenario(rejectingWallet);

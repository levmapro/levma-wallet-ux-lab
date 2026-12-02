import { rejectingWallet } from './adapters/rejecting-wallet.js';
import { createRejectedSignatureScenario } from './scenarios/rejected-signature.js';

export { SignatureRejectedError } from './wallet/message-signer.js';
export {
  createWalletMock,
  MockWalletError,
  type MockSignOutcome,
  type MockWallet,
  type MockWalletAccount,
  type MockWalletCall,
  type MockWalletErrorCode,
  type MockWalletOptions,
  type MockWalletState,
} from './wallet/mock-wallet.js';

export const rejectedSignatureScenario =
  createRejectedSignatureScenario(rejectingWallet);

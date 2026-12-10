import { runAccountSwitch } from './scenarios/account-switch.js';
import { runSignatureRejectionUx } from './scenarios/signature-rejection-ux.js';
import { runWalletDisconnection } from './scenarios/wallet-disconnection.js';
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

export function runSignatureRejectionUxScenario() {
  return runSignatureRejectionUx();
}

export function runAccountSwitchScenario() {
  return runAccountSwitch();
}

export function runWalletDisconnectionScenario() {
  return runWalletDisconnection();
}

export type {
  CoreUxScenarioId,
  ScenarioCheck,
  ScenarioResult,
  ScenarioRunError,
} from './scenarios/wallet-scenario.js';

import {
  type MessageSigner,
  SignatureRejectedError,
} from '../wallet/message-signer.js';

export const rejectingWallet: MessageSigner = {
  async signMessage() {
    throw new SignatureRejectedError();
  },
};

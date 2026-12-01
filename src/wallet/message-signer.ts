export interface MessageSigner {
  signMessage(message: Uint8Array): Promise<Uint8Array>;
}

export class SignatureRejectedError extends Error {
  constructor() {
    super('The wallet declined the signature request.');
    this.name = 'SignatureRejectedError';
  }
}

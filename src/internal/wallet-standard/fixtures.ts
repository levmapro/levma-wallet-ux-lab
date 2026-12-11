export type FixtureAccountId = 'alice' | 'bob';
export const demoMessage = 'LevMa Wallet UX Lab offline demo message';
const vectors = {
  alice: {
    label: 'Alice',
    address: 'EPiARCHFQB4dPvF3ck87xGBxLuSeCxkzZ9tvea83jMgT',
    publicKey:
      'c6f940121ac9cac0853f499e47197c257c5dc677b63f2e84c5e994e239d9f190',
    signature:
      'de5ef5547064b8e527d0682dcd437fa607b340934449d0f2af9c174c46659dfd0788aa54587ad1a11900f5bb0f0a3fbe062ef80a9223b32bd00a887622907104',
  },
  bob: {
    label: 'Bob',
    address: 'AfFe9pX561xPb6crhDJ4qoLKNLy288BeQnCtPKSJuGJk',
    publicKey:
      '8f85cea52a8d985032d7c966ab5cbd2a58f8fbfba41ed9f844746330d9483871',
    signature:
      '2c2e3b2a2a3b1ea522ee6131d3b4b13cdefec522e7357a254e2635e5f5893c4667b711365390144e0438e38ecd3ff78a33c44e66f2a982a5bdf1a29a1051d505',
  },
};

function decodeHex(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (byte) =>
    Number.parseInt(byte, 16),
  );
}

export function signingFixture(id: FixtureAccountId) {
  const { label, address, publicKey, signature } = vectors[id];
  return {
    label,
    address,
    publicKey: decodeHex(publicKey),
    signature: decodeHex(signature),
    message: new TextEncoder().encode(demoMessage),
  };
}

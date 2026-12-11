import { getWallets } from '@wallet-standard/app';
import type { Wallet, WalletAccount } from '@wallet-standard/base';
import { SignatureRejectedError } from '../../wallet/message-signer.js';
import type { SyntheticWalletFixture } from '../wallet-standard/bridge.js';
import { demoMessage } from '../wallet-standard/fixtures.js';

type DemoWallet = SyntheticWalletFixture['wallet'];

export function mountMessageReceipt(document: Document): () => void {
  const root = document.querySelector<HTMLElement>('main')!;
  const connect = root.querySelector<HTMLButtonElement>('[data-ui=connect]')!;
  const disconnect = root.querySelector<HTMLButtonElement>(
    '[data-ui=disconnect]',
  )!;
  const sign = root.querySelector<HTMLButtonElement>('[data-ui=sign]')!;
  const active = root.querySelector<HTMLOutputElement>('[data-ui=active]')!;
  const status = root.querySelector<HTMLOutputElement>('[data-ui=status]')!;
  const errorOutput = root.querySelector<HTMLOutputElement>('[data-ui=error]')!;
  const scope = root.querySelector<HTMLElement>('[data-ui=account-scope]')!;
  const effects = root.querySelector<HTMLOListElement>('[data-ui=effects]')!;
  root.querySelector('[data-ui=message]')!.textContent = demoMessage;

  let wallet: DemoWallet | undefined;
  let stopChanges: (() => void) | undefined;
  let session:
    { id: number; account: WalletAccount; revision: number } | undefined;
  let sessionCount = 0;
  let attemptCount = 0;
  let pending: number | undefined;
  let connecting = false;
  let disposed = false;
  let error: 'user-rejected' | 'disconnected' | 'wallet-error' | undefined;

  function render() {
    const canSign =
      session?.account.features.includes('solana:signMessage') &&
      session.account.chains.includes('solana:localnet');
    root.dataset.connection = connecting
      ? 'connecting'
      : session
        ? 'connected'
        : 'disconnected';
    root.dataset.pending = String(pending !== undefined);
    connect.disabled = !wallet || connecting || session !== undefined;
    disconnect.disabled = session === undefined;
    sign.disabled = !canSign || pending !== undefined;
    active.value = session?.account.address ?? '';
    scope.dataset.address = session?.account.address ?? '';
    scope.hidden = !session;
    status.value =
      pending !== undefined
        ? 'Waiting for signature'
        : session
          ? 'Connected'
          : 'Disconnected';
    errorOutput.dataset.code = error ?? '';
    errorOutput.value =
      error === 'user-rejected'
        ? 'Signature declined. You can try again.'
        : error === 'disconnected'
          ? 'Wallet disconnected.'
          : error
            ? 'Wallet action failed.'
            : '';
    for (const receipt of effects.querySelectorAll<HTMLElement>('li')) {
      receipt.hidden =
        receipt.dataset.session !== String(session?.id) ||
        receipt.dataset.address !== session?.account.address;
    }
  }

  function discover(entry: Wallet) {
    if (
      wallet ||
      entry.version !== '1.0.0' ||
      !entry.chains.includes('solana:localnet')
    )
      return;
    const features = entry.features as Partial<DemoWallet['features']>;
    if (
      features['standard:connect']?.version !== '1.0.0' ||
      features['standard:disconnect']?.version !== '1.0.0' ||
      features['standard:events']?.version !== '1.0.0' ||
      features['solana:signMessage']?.version !== '1.1.0'
    )
      return;
    wallet = entry as DemoWallet;
    stopChanges = wallet.features['standard:events'].on(
      'change',
      ({ accounts }) => {
        if (!session || !accounts || accounts[0] === session.account) return;
        pending = undefined;
        error = undefined;
        if (accounts[0]) {
          session.account = accounts[0];
          session.revision++;
        } else {
          session = undefined;
        }
        render();
      },
    );
    render();
  }

  const registry = getWallets();
  const offRegister = registry.on('register', (...registered) =>
    registered.forEach(discover),
  );
  registry.get().forEach(discover);

  connect.onclick = async () => {
    if (!wallet || connecting || session || disposed) return;
    connecting = true;
    error = undefined;
    render();
    try {
      await wallet.features['standard:connect'].connect();
      const [account] = wallet.accounts;
      if (!disposed && account)
        session = { id: ++sessionCount, account, revision: 0 };
    } catch {
      if (!disposed) error = 'wallet-error';
    } finally {
      connecting = false;
      if (!disposed) render();
    }
  };

  disconnect.onclick = async () => {
    if (!wallet || !session) return;
    session = undefined;
    pending = undefined;
    error = undefined;
    connecting = true;
    render();
    try {
      await wallet.features['standard:disconnect'].disconnect();
    } catch {
      if (!disposed) error = 'wallet-error';
    } finally {
      connecting = false;
      if (!disposed) render();
    }
  };

  sign.onclick = async () => {
    if (!wallet || !session || sign.disabled || disposed) return;
    const owner = session;
    const account = owner.account;
    const revision = owner.revision;
    const attempt = ++attemptCount;
    pending = attempt;
    root.dataset.attempt = String(attempt);
    error = undefined;
    render();
    const isCurrent = () =>
      !disposed && session === owner && owner.revision === revision;
    let outcome: 'approved' | 'rejected' | 'failed' = 'failed';
    try {
      const [result] = await wallet.features['solana:signMessage'].signMessage({
        account,
        message: new TextEncoder().encode(demoMessage),
      });
      if (result.signature.length !== 64)
        throw new Error('Unexpected signature length');
      outcome = 'approved';
      if (isCurrent()) {
        const receipt = document.createElement('li');
        receipt.dataset.attempt = String(attempt);
        receipt.dataset.session = String(owner.id);
        receipt.dataset.address = account.address;
        receipt.textContent = `Receipt for ${account.label ?? account.address}`;
        effects.append(receipt);
      }
    } catch (failure) {
      const rejected = failure instanceof SignatureRejectedError;
      outcome = rejected ? 'rejected' : 'failed';
      if (isCurrent()) {
        error = rejected
          ? 'user-rejected'
          : failure instanceof Error &&
              'code' in failure &&
              failure.code === 'DISCONNECTED'
            ? 'disconnected'
            : 'wallet-error';
      }
    } finally {
      if (pending === attempt) pending = undefined;
      if (!disposed) {
        const marker = document.createElement('span');
        marker.dataset.settled = String(attempt);
        marker.dataset.outcome = outcome;
        root.querySelector('[data-ui=settled]')!.append(marker);
        render();
      }
    }
  };
  render();

  return () => {
    disposed = true;
    session = undefined;
    pending = undefined;
    offRegister();
    stopChanges?.();
    connect.onclick = disconnect.onclick = sign.onclick = null;
  };
}

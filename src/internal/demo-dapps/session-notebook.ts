import { getWallets } from '@wallet-standard/app';
import type { Wallet, WalletAccount } from '@wallet-standard/base';
import { SignatureRejectedError } from '../../wallet/message-signer.js';
import type { SyntheticWalletFixture } from '../wallet-standard/bridge.js';
import { demoMessage } from '../wallet-standard/fixtures.js';

type DemoWallet = SyntheticWalletFixture['wallet'];
type NotebookError = 'user-rejected' | 'disconnected' | 'wallet-error';

interface Operation {
  readonly id: number;
  readonly session: number;
  readonly accountVersion: number;
  readonly account: WalletAccount;
}

interface State {
  readonly session: number;
  readonly accountVersion: number;
  readonly account: WalletAccount | null;
  readonly connecting: boolean;
  readonly operation: Operation | null;
  readonly error: NotebookError | null;
  readonly journal: readonly Operation[];
}

type Action =
  | { type: 'connecting' }
  | { type: 'connected'; account: WalletAccount }
  | { type: 'account'; account: WalletAccount | null }
  | { type: 'disconnect' }
  | { type: 'disconnected' }
  | { type: 'failed' }
  | { type: 'start'; operation: Operation }
  | { type: 'settle'; operation: Operation; error: NotebookError | null };

function reduce(state: State, action: Action): State {
  switch (action.type) {
    case 'connecting':
      return { ...state, connecting: true, error: null };
    case 'connected':
      return {
        ...state,
        connecting: false,
        session: state.session + 1,
        accountVersion: 0,
        account: action.account,
        error: null,
      };
    case 'account':
      if (!state.account || action.account === state.account) return state;
      return action.account
        ? {
            ...state,
            account: action.account,
            accountVersion: state.accountVersion + 1,
            operation: null,
            error: null,
          }
        : {
            ...state,
            session: state.session + 1,
            account: null,
            operation: null,
            error: null,
          };
    case 'disconnect':
      return {
        ...state,
        connecting: true,
        session: state.session + 1,
        account: null,
        operation: null,
        error: null,
      };
    case 'disconnected':
      return { ...state, connecting: false };
    case 'failed':
      return { ...state, connecting: false, error: 'wallet-error' };
    case 'start':
      return { ...state, operation: action.operation, error: null };
    case 'settle': {
      const { operation, error } = action;
      if (
        operation.session !== state.session ||
        operation.accountVersion !== state.accountVersion
      )
        return state;
      return {
        ...state,
        operation:
          state.operation?.id === operation.id ? null : state.operation,
        error,
        journal: error ? state.journal : [...state.journal, operation],
      };
    }
  }
}

export function mountSessionNotebook(document: Document): () => void {
  const root = document.querySelector<HTMLElement>('main')!;
  const walletPicker =
    root.querySelector<HTMLSelectElement>('[data-ui=wallets]')!;
  const openButton =
    root.querySelector<HTMLButtonElement>('[data-ui=connect]')!;
  const closeButton = root.querySelector<HTMLButtonElement>(
    '[data-ui=disconnect]',
  )!;
  const review = root.querySelector<HTMLButtonElement>('[data-ui=sign]')!;
  const confirmation = root.querySelector<HTMLDialogElement>('dialog')!;
  const confirm =
    confirmation.querySelector<HTMLButtonElement>('[data-ui=confirm]')!;
  const cancel =
    confirmation.querySelector<HTMLButtonElement>('[data-ui=cancel]')!;
  const active = root.querySelector<HTMLOutputElement>('[data-ui=active]')!;
  const workspace = root.querySelector<HTMLElement>('[data-ui=account-scope]')!;
  const status = root.querySelector<HTMLOutputElement>('[data-ui=status]')!;
  const errorOutput = root.querySelector<HTMLOutputElement>('[data-ui=error]')!;
  const effects = root.querySelector<HTMLOListElement>('[data-ui=effects]')!;
  root.querySelector('[data-ui=message]')!.textContent = demoMessage;

  const eligible = new Map<string, DemoWallet>();
  let wallet: DemoWallet | undefined;
  let unsubscribe: (() => void) | undefined;
  let disposed = false;
  let attemptCount = 0;
  let state: State = {
    session: 0,
    accountVersion: 0,
    account: null,
    connecting: false,
    operation: null,
    error: null,
    journal: [],
  };

  function render() {
    root.dataset.connection = state.connecting
      ? 'connecting'
      : state.account
        ? 'connected'
        : 'disconnected';
    root.dataset.pending = String(state.operation !== null);
    walletPicker.disabled = state.connecting || state.account !== null;
    openButton.disabled =
      !eligible.has(walletPicker.value) || walletPicker.disabled;
    closeButton.disabled = !state.account;
    review.disabled =
      !state.account?.features.includes('solana:signMessage') ||
      !state.account.chains.includes('solana:localnet') ||
      Boolean(state.operation);
    active.value = state.account?.address ?? '';
    workspace.hidden = !state.account;
    workspace.dataset.address = state.account?.address ?? '';
    status.value = state.operation
      ? 'Waiting to save entry'
      : state.account
        ? 'Workspace open'
        : 'Workspace closed';
    errorOutput.dataset.code = state.error ?? '';
    errorOutput.value =
      state.error === 'user-rejected'
        ? 'Entry unsigned. You can review it again.'
        : state.error === 'disconnected'
          ? 'Connection lost.'
          : state.error
            ? 'Wallet action failed.'
            : '';

    for (const operation of state.journal.slice(effects.childElementCount)) {
      const item = document.createElement('li');
      item.dataset.attempt = String(operation.id);
      item.dataset.address = operation.account.address;
      item.dataset.session = String(operation.session);
      item.textContent = `Signed notebook entry for ${operation.account.label ?? operation.account.address}`;
      effects.append(item);
    }
    for (const item of effects.querySelectorAll<HTMLElement>('li')) {
      item.hidden =
        item.dataset.session !== String(state.session) ||
        item.dataset.address !== state.account?.address;
    }
  }

  function dispatch(action: Action) {
    if (disposed) return;
    state = reduce(state, action);
    render();
  }

  function addWallets(...candidates: Wallet[]) {
    for (const candidate of candidates) {
      if (
        candidate.version !== '1.0.0' ||
        !candidate.chains.includes('solana:localnet') ||
        eligible.has(candidate.name)
      )
        continue;
      const versions = candidate.features as Partial<DemoWallet['features']>;
      if (
        versions['standard:connect']?.version !== '1.0.0' ||
        versions['standard:events']?.version !== '1.0.0' ||
        versions['standard:disconnect']?.version !== '1.0.0' ||
        versions['solana:signMessage']?.version !== '1.1.0'
      )
        continue;
      eligible.set(candidate.name, candidate as DemoWallet);
      const option = document.createElement('option');
      option.value = candidate.name;
      option.textContent = candidate.name;
      walletPicker.append(option);
    }
    render();
  }

  const registry = getWallets();
  const offRegister = registry.on('register', addWallets);
  addWallets(...registry.get());
  walletPicker.onchange = render;
  openButton.onclick = async () => {
    const selected = eligible.get(walletPicker.value);
    if (!selected || openButton.disabled) return;
    unsubscribe?.();
    wallet = selected;
    unsubscribe = selected.features['standard:events'].on(
      'change',
      ({ accounts }) => {
        if (!accounts) return;
        if (confirmation.open && accounts[0] !== state.account)
          confirmation.close();
        dispatch({ type: 'account', account: accounts[0] ?? null });
      },
    );
    dispatch({ type: 'connecting' });
    try {
      await selected.features['standard:connect'].connect();
      const [account] = selected.accounts;
      dispatch(
        account ? { type: 'connected', account } : { type: 'disconnected' },
      );
    } catch {
      dispatch({ type: 'failed' });
    }
  };
  closeButton.onclick = async () => {
    if (!wallet || !state.account) return;
    if (confirmation.open) confirmation.close();
    dispatch({ type: 'disconnect' });
    try {
      await wallet.features['standard:disconnect'].disconnect();
      dispatch({ type: 'disconnected' });
    } catch {
      dispatch({ type: 'failed' });
    }
  };
  review.onclick = () => confirmation.showModal();
  cancel.onclick = () => confirmation.close();
  confirm.onclick = async () => {
    if (!wallet || !state.account || state.operation || disposed) return;
    confirmation.close();
    const operation: Operation = {
      id: ++attemptCount,
      session: state.session,
      accountVersion: state.accountVersion,
      account: state.account,
    };
    root.dataset.attempt = String(operation.id);
    dispatch({ type: 'start', operation });
    let error: NotebookError | null = null;
    try {
      const [signed] = await wallet.features['solana:signMessage'].signMessage({
        account: operation.account,
        message: new TextEncoder().encode(demoMessage),
      });
      if (signed.signature.length !== 64) error = 'wallet-error';
    } catch (failure) {
      if (failure instanceof SignatureRejectedError) error = 'user-rejected';
      else if (
        failure instanceof Error &&
        'code' in failure &&
        failure.code === 'DISCONNECTED'
      )
        error = 'disconnected';
      else error = 'wallet-error';
    } finally {
      dispatch({ type: 'settle', operation, error });
      if (!disposed) {
        const marker = document.createElement('span');
        marker.dataset.settled = String(operation.id);
        marker.dataset.outcome =
          error === 'user-rejected'
            ? 'rejected'
            : error
              ? 'failed'
              : 'approved';
        root.querySelector('[data-ui=settled]')!.append(marker);
      }
    }
  };

  return () => {
    disposed = true;
    offRegister();
    unsubscribe?.();
    if (confirmation.open) confirmation.close();
    walletPicker.onchange =
      openButton.onclick =
      closeButton.onclick =
      review.onclick =
      cancel.onclick =
      confirm.onclick =
        null;
  };
}

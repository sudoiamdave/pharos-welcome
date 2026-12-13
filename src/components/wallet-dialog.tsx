"use client";

import { ArrowLeft, ArrowUpRight, FileKey2, KeyRound, Plus, WalletCards, X } from "lucide-react";
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import type { Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { useWallet } from "./wallet-provider";

type Mode = "menu" | "create" | "keyfile" | "privateKey";
const maxKeyfileBytes = 256 * 1024;

function assertKeyfile(source: string) {
  const file = JSON.parse(source) as { version?: unknown; crypto?: unknown; Crypto?: unknown };
  const parameters = (file.crypto ?? file.Crypto) as {
    kdf?: unknown;
    kdfparams?: { n?: number; r?: number; p?: number; c?: number; dklen?: number };
  } | undefined;
  const kdf = parameters?.kdfparams;
  if (file.version !== 3 || !kdf || kdf.dklen !== 32) throw new Error("Unsupported keystore.");
  const validScrypt = parameters?.kdf === "scrypt" &&
    Number.isInteger(kdf.n) && kdf.n! >= 1024 && kdf.n! <= 262_144 &&
    Number.isInteger(kdf.r) && kdf.r! > 0 && kdf.r! <= 8 && kdf.p === 1;
  const validPbkdf2 = parameters?.kdf === "pbkdf2" && Number.isInteger(kdf.c) && kdf.c! >= 10_000 && kdf.c! <= 1_000_000;
  if (!validScrypt && !validPbkdf2) throw new Error("Unsupported keystore encryption parameters.");
}

function downloadKeyfile(json: string, address: string) {
  const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `pharos-atlantic-${address.slice(2, 10)}.json`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 5_000);
}

export function WalletDialog({ open, onClose, onConnected, signingOnly = false, initialMode = "menu" }: {
  open: boolean;
  onClose(): void;
  onConnected?(): void;
  signingOnly?: boolean;
  initialMode?: Mode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const operation = useRef(0);
  const connectedOnClose = useRef(false);
  const { connectLocal, connectBrowser } = useWallet();
  const [selectedMode, setMode] = useState<Mode>();
  const mode = selectedMode ?? initialMode;
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [keyfile, setKeyfile] = useState<File | null>(null);
  const [privateKeyText, setPrivateKeyText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const node = dialog.current;
    if (open && node && !node.open) node.showModal();
    if (!open && node?.open) node.close();
    return () => { operation.current++; };
  }, [open]);

  const reset = () => {
    operation.current++;
    setMode(undefined);
    setPassword("");
    setRepeat("");
    setKeyfile(null);
    setPrivateKeyText("");
    setError("");
    setBusy(false);
  };

  const close = (connected = false) => {
    connectedOnClose.current = connected;
    reset();
    onClose();
  };

  function handleClose() {
    if (!connectedOnClose.current) return;
    connectedOnClose.current = false;
    onConnected?.();
  }

  const choose = (next: Mode) => {
    reset();
    setMode(next);
  };

  function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    setKeyfile(file ?? null);
    setError(file && file.size > maxKeyfileBytes ? "Choose a keyfile smaller than 256 KB." : "");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (mode !== "keyfile" && password !== repeat) {
      setError("The passwords must match.");
      return;
    }
    if (mode === "keyfile" && (!keyfile || keyfile.size > maxKeyfileBytes)) {
      setError("Choose an encrypted Ethereum JSON keyfile under 256 KB.");
      return;
    }
    const pastedKey = privateKeyText.trim();
    if (mode === "privateKey" && !/^0x[\da-f]{64}$/i.test(pastedKey)) {
      setError("Enter a 0x-prefixed 32-byte private key.");
      return;
    }

    const current = ++operation.current;
    setBusy(true);
    try {
      const { Wallet } = await import("ethers");
      let secret: Hex;
      let backup: string | undefined;
      if (mode === "create") {
        secret = generatePrivateKey();
        backup = await new Wallet(secret).encrypt(password);
      } else if (mode === "privateKey") {
        secret = pastedKey as Hex;
        backup = await new Wallet(secret).encrypt(password);
      } else if (keyfile) {
        const source = await keyfile.text();
        assertKeyfile(source);
        const unlocked = await Wallet.fromEncryptedJson(source, password);
        secret = unlocked.privateKey as Hex;
      } else {
        return;
      }
      if (current !== operation.current) return;
      const signer = privateKeyToAccount(secret);
      if (backup) downloadKeyfile(backup, signer.address);
      connectLocal(signer);
      close(true);
    } catch {
      if (current !== operation.current) return;
      setError(mode === "keyfile" ? "The keyfile could not be opened. Check its format and password."
        : mode === "privateKey" ? "That private key could not be imported. Check it and try again."
        : "The wallet could not be created. Try again.");
    } finally {
      if (current === operation.current) setBusy(false);
    }
  }

  async function viewBrowser() {
    const current = ++operation.current;
    setBusy(true);
    setError("");
    try {
      const connected = await connectBrowser(() => current === operation.current && dialog.current?.open === true);
      if (connected && current === operation.current) close(true);
    } catch (cause) {
      if (current === operation.current) setError(cause instanceof Error && cause.message.includes("extension")
        ? cause.message
        : "No account was connected. Check your browser wallet and try again.");
    } finally {
      if (current === operation.current) setBusy(false);
    }
  }

  const title = mode === "create" ? "Create test wallet"
    : mode === "keyfile" ? "Use saved test wallet"
    : mode === "privateKey" ? "Import account key"
    : "Connect your wallet";
  return (
    <dialog ref={dialog} className="wallet-dialog" aria-labelledby="wallet-dialog-title" onClose={handleClose} onCancel={(event) => { event.preventDefault(); close(); }}>
      <div className="dialog-head">
        {mode !== "menu" && (
          <button className="icon-button" type="button" aria-label="Back to wallet options" onClick={() => choose("menu")}>
            <ArrowLeft size={18} aria-hidden="true" />
          </button>
        )}
        <button className="icon-button close-dialog" type="button" aria-label="Close wallet menu" onClick={() => close()}>
          <X size={19} aria-hidden="true" />
        </button>
      </div>
      <h2 id="wallet-dialog-title">{title}</h2>
      {mode === "menu" ? (
        <>
          <p className="muted">Choose a dedicated Atlantic test wallet, or connect an extension that can sign native Pharos transactions.</p>
          <div className="wallet-options">
            <button type="button" onClick={() => choose("create")} disabled={busy}>
              <span className="action-icon"><Plus size={19} aria-hidden="true" /></span>
              <span><strong>Create test wallet</strong><small>Generate an address and download an encrypted backup.</small></span>
              <ArrowUpRight size={16} aria-hidden="true" />
            </button>
            <button type="button" onClick={() => choose("keyfile")} disabled={busy}>
              <span className="action-icon"><FileKey2 size={19} aria-hidden="true" /></span>
              <span><strong>Use saved test wallet</strong><small>Open an encrypted keyfile with its password.</small></span>
              <ArrowUpRight size={16} aria-hidden="true" />
            </button>
            <button type="button" onClick={() => choose("privateKey")} disabled={busy}>
              <span className="action-icon"><KeyRound size={19} aria-hidden="true" /></span>
              <span><strong>Import account key</strong><small>Use your extension address here by pasting its testnet private key.</small></span>
              <ArrowUpRight size={16} aria-hidden="true" />
            </button>
            {!signingOnly && <button type="button" onClick={viewBrowser} disabled={busy}>
              <span className="action-icon"><WalletCards size={19} aria-hidden="true" /></span>
              <span><strong>Connect browser wallet</strong><small>Sign with an extension on Atlantic. It must support raw digest signing.</small></span>
              <ArrowUpRight size={16} aria-hidden="true" />
            </button>}
          </div>
        </>
      ) : (
        <form className="dialog-form" onSubmit={submit}>
          <p className="muted">{mode === "create"
            ? "Choose a backup password with at least 10 characters. We’ll download your encrypted backup and connect your new test wallet. Keep the backup and password to reconnect later."
            : mode === "privateKey"
            ? "Paste your Atlantic testnet account key. It stays in this browser tab, is encrypted locally for the downloaded backup, and is never sent to the server."
            : "Choose a dedicated testnet keyfile. It opens locally in this browser."}</p>
          {mode === "keyfile" && <label>Encrypted JSON keyfile<input type="file" accept=".json,application/json" onChange={chooseFile} required /></label>}
          {mode === "privateKey" && <label>Private key<input type="password" maxLength={66} autoComplete="off" spellCheck={false} value={privateKeyText} onChange={(event) => setPrivateKeyText(event.target.value)} required /></label>}
          <label>{mode === "keyfile" ? "Keyfile password" : "Backup password"}<input type="password" maxLength={128} minLength={mode === "keyfile" ? 1 : 10} autoComplete={mode === "keyfile" ? "current-password" : "new-password"} value={password} onChange={(event) => setPassword(event.target.value)} required /></label>
          {mode !== "keyfile" && <label>Confirm password<input type="password" maxLength={128} minLength={10} autoComplete="new-password" value={repeat} onChange={(event) => setRepeat(event.target.value)} required /></label>}
          <button className="button button-primary" type="submit" disabled={busy}>{busy ? "Opening wallet…" : mode === "keyfile" ? "Connect testnet wallet" : mode === "privateKey" ? "Import wallet and download backup" : "Create wallet and download backup"}</button>
        </form>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
    </dialog>
  );
}

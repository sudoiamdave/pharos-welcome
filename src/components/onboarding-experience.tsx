"use client";

import { Waves, X } from "lucide-react";
import dynamic from "next/dynamic";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ATLANTIC_EXPLORER } from "../lib/network";
import { focusGuideStep, OnboardingGuide } from "./onboarding-guide";
import { useOnboarding } from "./use-onboarding";
import { WalletDialog } from "./wallet-dialog";
import { useWallet } from "./wallet-provider";

const AtlanticExplore = dynamic(() => import("./atlantic-explore").then((module) => module.AtlanticExplore), {
  ssr: false,
  loading: () => <p className="panel explore-loading" role="status">Loading the Atlantic passage…</p>,
});

function Demo({ check, connect, explorer, proof }: {
  check: ReturnType<typeof useOnboarding>;
  connect(mode: "create" | "menu"): void;
  explorer: string;
  proof?: ReactNode;
}) {
  const [tab, setTab] = useState<"guide" | "explore">("guide");
  const focusOnReturn = useRef(false);
  const guideTab = useRef<HTMLButtonElement>(null);
  const exploreTab = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (tab === "guide" && focusOnReturn.current) {
      focusGuideStep();
      focusOnReturn.current = false;
    }
  }, [tab]);

  useEffect(() => {
    function followFragment() {
      if (window.location.hash.startsWith("#guide-")) focusGuideStep();
      if (window.location.hash === "#finalized-registration") {
        const example = document.querySelector<HTMLDetailsElement>("details#finalized-registration");
        if (example) example.open = true;
      }
    }
    followFragment();
    window.addEventListener("hashchange", followFragment);
    return () => window.removeEventListener("hashchange", followFragment);
  }, []);

  function handleTabKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Home") guideTab.current?.focus();
    else if (event.key === "End") exploreTab.current?.focus();
    else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      (document.activeElement === guideTab.current ? exploreTab : guideTab).current?.focus();
    } else return;
    event.preventDefault();
  }

  return (
    <>
      <header className="demo-intro">
        <p className="network-label"><Waves size={17} aria-hidden="true" /> Atlantic Testnet</p>
        <h1>Try gasless on Pharos</h1>
        <p>Set up a test wallet, join sponsorship, and check who paid for your transaction.</p>
      </header>
      <div className="demo-tabs" role="tablist" aria-label="Demo modes" onKeyDown={handleTabKeys}>
        <button ref={guideTab} type="button" role="tab" id="guide-tab" aria-controls="guide-panel" aria-selected={tab === "guide"} tabIndex={tab === "guide" ? 0 : -1} onClick={() => setTab("guide")}>Guide</button>
        <button ref={exploreTab} type="button" role="tab" id="explore-tab" aria-controls="explore-panel" aria-selected={tab === "explore"} tabIndex={tab === "explore" ? 0 : -1} onClick={() => setTab("explore")}>Explore</button>
      </div>
      <div id="guide-panel" role="tabpanel" aria-labelledby="guide-tab" hidden={tab !== "guide"}>
        <OnboardingGuide check={check} connect={connect} explorer={explorer} visible={tab === "guide"} proof={proof} />
      </div>
      <div id="explore-panel" role="tabpanel" aria-labelledby="explore-tab" hidden={tab !== "explore"}>
        {tab === "explore" && <AtlanticExplore onOpenGuide={() => { focusOnReturn.current = true; setTab("guide"); }} />}
      </div>
    </>
  );
}

export function OnboardingExperience({ proof }: { proof?: ReactNode }) {
  const { config, wallet } = useWallet();
  const [walletDialog, setWalletDialog] = useState<"create" | "menu" | null>(null);
  const [noticeReady, setNoticeReady] = useState(false);
  const [noticeDismissed, setNoticeDismissed] = useState(false);
  const check = useOnboarding();
  const explorer = config?.explorerUrl ?? ATLANTIC_EXPLORER;

  useEffect(() => {
    try {
      setNoticeDismissed(window.localStorage.getItem("pharos-wallet-signing-notice") === "1");
    } catch {
      // Storage can be unavailable in privacy modes; keep the notice visible.
    }
    setNoticeReady(true);
  }, []);

  function dismissNotice() {
    setNoticeDismissed(true);
    try {
      window.localStorage.setItem("pharos-wallet-signing-notice", "1");
    } catch {
      // The dismissal still applies for this page view.
    }
  }

  const showSigningNotice = noticeReady && !noticeDismissed && wallet?.kind !== "local";
  return (
    <>
      <Demo check={check} connect={setWalletDialog} explorer={explorer} proof={proof} />
      {showSigningNotice && (
        <aside className="signing-notice" role="status" aria-live="polite" aria-label="Wallet signing notice">
          <div>
            <strong>Most wallets block raw eth_sign</strong>
            <p>Rabby and current MetaMask cannot sign the native Pharos digest. To keep your address, import its Atlantic key under Other wallet options.</p>
            <button className="text-button" type="button" onClick={() => setWalletDialog("menu")}>Open wallet options</button>
          </div>
          <button className="icon-button" type="button" aria-label="Dismiss wallet signing notice" onClick={dismissNotice}>
            <X size={17} aria-hidden="true" />
          </button>
        </aside>
      )}
      <WalletDialog
        open={walletDialog !== null}
        initialMode={walletDialog ?? "menu"}
        onClose={() => setWalletDialog(null)}
        onConnected={() => focusGuideStep("nearest")}
        signingOnly={wallet?.kind === "browser"}
      />
    </>
  );
}

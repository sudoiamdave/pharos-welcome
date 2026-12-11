"use client";

import { Waves } from "lucide-react";
import dynamic from "next/dynamic";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ATLANTIC_EXPLORER } from "../lib/network";
import { focusGuideStep, OnboardingGuide, type OnboardingStep } from "./onboarding-guide";
import { useOnboarding } from "./use-onboarding";
import { WalletDialog } from "./wallet-dialog";
import { useWallet } from "./wallet-provider";

const AtlanticExplore = dynamic(() => import("./atlantic-explore").then((module) => module.AtlanticExplore), {
  ssr: false,
  loading: () => <p className="panel explore-loading" role="status">Loading the Atlantic passage…</p>,
});

function Demo({ check, connect, explorer, proof, showPlayground }: {
  check: ReturnType<typeof useOnboarding>;
  connect(): void;
  explorer: string;
  proof?: ReactNode;
  showPlayground: boolean;
}) {
  const [tab, setTab] = useState<"guide" | "explore">("guide");
  const stepToFocus = useRef<OnboardingStep>(undefined);
  const guideTab = useRef<HTMLButtonElement>(null);
  const exploreTab = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (tab === "guide" && stepToFocus.current) {
      focusGuideStep(stepToFocus.current);
      stepToFocus.current = undefined;
    }
  }, [tab]);

  useEffect(() => {
    const step = window.location.hash.slice("#guide-".length);
    if (window.location.hash.startsWith("#guide-") && (step === "connect" || step === "prepare" || step === "register" || step === "verify")) {
      focusGuideStep(step);
    }
  }, []);

  useEffect(() => {
    if (showPlayground && window.location.hash === "#guide-test") focusGuideStep("test");
  }, [showPlayground]);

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
        <h1>Run the live onboarding demo</h1>
        <p>{showPlayground
          ? "Connect a test wallet, register it, then run a sponsored contract test and verify who paid."
          : "Try a sponsored action, then verify the transaction and fee payer."}</p>
      </header>
      {proof}
      <div className="demo-tabs" role="tablist" aria-label="Demo modes" onKeyDown={handleTabKeys}>
        <button ref={guideTab} type="button" role="tab" id="guide-tab" aria-controls="guide-panel" aria-selected={tab === "guide"} tabIndex={tab === "guide" ? 0 : -1} onClick={() => setTab("guide")}>Guide</button>
        <button ref={exploreTab} type="button" role="tab" id="explore-tab" aria-controls="explore-panel" aria-selected={tab === "explore"} tabIndex={tab === "explore" ? 0 : -1} onClick={() => setTab("explore")}>Explore</button>
      </div>
      <div id="guide-panel" role="tabpanel" aria-labelledby="guide-tab" hidden={tab !== "guide"}>
        <OnboardingGuide check={check} connect={connect} explorer={explorer} />
      </div>
      <div id="explore-panel" role="tabpanel" aria-labelledby="explore-tab" hidden={tab !== "explore"}>
        {tab === "explore" && <AtlanticExplore onViewStep={(step) => { stepToFocus.current = step; setTab("guide"); }} />}
      </div>
    </>
  );
}

export function OnboardingExperience({ proof }: { proof?: ReactNode }) {
  const { config, wallet } = useWallet();
  const [connectOpen, setConnectOpen] = useState(false);
  const check = useOnboarding();
  const explorer = config?.explorerUrl ?? ATLANTIC_EXPLORER;
  const showPlayground = config?.sponsorshipMode === "faucet-warmup" && !!config.playground;
  return (
    <>
      <Demo check={check} connect={() => setConnectOpen(true)} explorer={explorer} proof={proof} showPlayground={showPlayground} />
      <WalletDialog
        open={connectOpen}
        onClose={() => setConnectOpen(false)}
        onConnected={() => focusGuideStep("connect")}
        signingOnly={wallet?.kind === "browser"}
      />
    </>
  );
}

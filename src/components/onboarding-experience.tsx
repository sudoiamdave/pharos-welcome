"use client";

import { ArrowRight, ArrowUpRight, Waves } from "lucide-react";
import dynamic from "next/dynamic";
import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ATLANTIC_EXPLORER } from "../lib/network";
import { focusGuideStep, OnboardingGuide, type OnboardingStep } from "./onboarding-guide";
import { useOnboarding } from "./use-onboarding";
import { WalletDialog } from "./wallet-dialog";
import { useWallet } from "./wallet-provider";
import { WalletSummary } from "./wallet-summary";

const AtlanticExplore = dynamic(() => import("./atlantic-explore").then((module) => module.AtlanticExplore), {
  ssr: false,
  loading: () => <p className="panel explore-loading" role="status">Loading the Atlantic passage…</p>,
});

function Demo({ check, connect, explorer, proof }: {
  check: ReturnType<typeof useOnboarding>;
  connect(): void;
  explorer: string;
  proof?: ReactNode;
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
        <p>Try a sponsored action, then verify the transaction and fee payer.</p>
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

export function OnboardingExperience({ demo = false, proof }: { demo?: boolean; proof?: ReactNode }) {
  const { wallet, config } = useWallet();
  const [connectOpen, setConnectOpen] = useState(false);
  const check = useOnboarding();
  const explorer = config?.explorerUrl ?? ATLANTIC_EXPLORER;
  const connect = () => setConnectOpen(true);
  return (
    <>
      {demo ? <Demo check={check} connect={connect} explorer={explorer} proof={proof} /> : (
        <>
          <section className="hero">
            <div className="hero-copy">
              <p className="network-label"><Waves size={17} aria-hidden="true" /> Atlantic Testnet</p>
              <h1>Get started on Pharos without needing gas tokens.</h1>
              <p>Register your test wallet. Pharos Welcome can cover the fee for eligible actions.</p>
              <div className="hero-actions">
                {wallet
                  ? <Link className="button button-primary" href="/demo">Continue onboarding <ArrowRight size={17} aria-hidden="true" /></Link>
                  : <>
                    <button className="button button-primary" type="button" onClick={connect}>Connect wallet <ArrowRight size={17} aria-hidden="true" /></button>
                    <Link className="text-button" href="/demo">View the demo <ArrowUpRight size={16} aria-hidden="true" /></Link>
                  </>}
              </div>
            </div>
            <div className="hero-visual" aria-hidden="true">
              <div className="hero-art"><Image src="/atlantic-swell.jpg" alt="" fill preload sizes="(max-width: 740px) calc(100vw - 48px), (max-width: 1280px) 47vw, 592px" /></div>
            </div>
          </section>
          <WalletSummary check={check} horizontal />
        </>
      )}
      <WalletDialog open={connectOpen} onClose={() => setConnectOpen(false)} />
    </>
  );
}

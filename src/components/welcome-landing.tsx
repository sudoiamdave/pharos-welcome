"use client";

import { ArrowDown, ArrowRight, ArrowUpRight, ChevronDown, Menu, Wallet, Waves, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type ReactNode } from "react";
import { ATLANTIC_EXPLORER } from "../lib/network";
import { useOnboarding } from "./use-onboarding";
import { useWelcomeScroll } from "./use-welcome-scroll";
import { WalletDialog } from "./wallet-dialog";
import { useWallet } from "./wallet-provider";
import { WalletSummary } from "./wallet-summary";
import { WelcomeActions } from "./welcome-actions";
import { WelcomeScene, WelcomeStill } from "./welcome-scene";
import styles from "./welcome-landing.module.css";

const campaign = "https://daffy-helicona-72b.notion.site/Build-Gasless-on-Pharos-Developer-Challenge-42be6346f1e880538bc4d1da4389ca72";

function Letters({ text, offset = 0 }: { text: string; offset?: number }) {
  return [...text].map((letter, index) => (
    <span className={styles.letter} key={index} style={{ animationDelay: 160 + (offset + index) * 36 + "ms" }}>{letter}</span>
  ));
}

function ActionPill({ children, icon }: { children: ReactNode; icon: ReactNode }) {
  return <>{children}<span className={styles.pillIcon} aria-hidden="true">{icon}</span></>;
}

function WelcomeMenu() {
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const storyLink = useRef<HTMLAnchorElement>(null);
  const destination = useRef<string>(null);
  const [open, setOpen] = useState(false);

  function show() {
    dialog.current?.showModal();
    setOpen(true);
    storyLink.current?.focus();
  }

  function close() {
    dialog.current?.close();
  }

  function goTo(heading: string) {
    destination.current = heading;
    close();
  }

  function restore() {
    setOpen(false);
    const heading = destination.current ? document.getElementById(destination.current) : null;
    destination.current = null;
    (heading ?? trigger.current)?.focus({ preventScroll: true });
  }

  return (
    <>
      <button ref={trigger} type="button" className={styles.roundButton} onClick={show} aria-label="Open menu" aria-haspopup="dialog" aria-expanded={open} aria-controls="welcome-menu">
        <Menu size={21} aria-hidden="true" />
      </button>
      <dialog ref={dialog} id="welcome-menu" className={styles.menu} aria-label="Site menu" onClose={restore}>
        <button type="button" className={styles.roundButton} onClick={close} aria-label="Close menu"><X size={23} aria-hidden="true" /></button>
        <nav aria-label="Landing sections">
          <a href="#top" onClick={() => goTo("welcome-wordmark")}>Home</a>
          <a ref={storyLink} href="#how-it-works" onClick={() => goTo("activation-heading")}>How it works</a>
          <a href="#onboarding" onClick={() => goTo("onboarding-heading")}>First actions</a>
          <Link href="/demo" onClick={close}>Judge demo</Link>
        </nav>
      </dialog>
    </>
  );
}

function WelcomeFooter() {
  return (
    <footer className={styles.footer}>
      <div className={styles.footerLead}><Waves aria-hidden="true" size={24} /><span>Pharos Welcome</span></div>
      <nav aria-label="Project links">
        <Link href="/demo">Judge demo <ArrowUpRight aria-hidden="true" size={15} /></Link>
        <Link href="/admin">Sponsor console <ArrowUpRight aria-hidden="true" size={15} /></Link>
      </nav>
      <nav aria-label="Pharos resources">
        <a href={ATLANTIC_EXPLORER} target="_blank" rel="noreferrer">Atlantic explorer <ArrowUpRight aria-hidden="true" size={15} /></a>
        <a href={campaign} target="_blank" rel="noreferrer">Developer challenge <ArrowUpRight aria-hidden="true" size={15} /></a>
      </nav>
    </footer>
  );
}

export function WelcomeLanding() {
  const { wallet, config } = useWallet();
  const showPlayground = config?.sponsorshipMode === "faucet-warmup" && !!config.playground;
  const check = useOnboarding();
  const router = useRouter();
  const landing = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const story = useRef<HTMLElement>(null);
  const actions = useRef<HTMLElement>(null);
  const [walletOpen, setWalletOpen] = useState(false);
  const [mediaFallback, setMediaFallback] = useState(false);
  const nextSection = useWelcomeScroll(landing, story, actions);

  function start() {
    if (wallet) router.push("/demo");
    else setWalletOpen(true);
  }

  return (
    <div ref={landing} className={styles.landing} data-scrolled="false" data-at-end="false">
      <a className="skip-link" href="#onboarding">Skip to onboarding</a>
      <div className={styles.grain} aria-hidden="true" />
      <header className={styles.topbar}>
        <nav className={styles.topnav} aria-label="Main navigation">
          <div className={styles.topLeft}>
            <button type="button" className={styles.pill + " " + styles.topAction} onClick={start}>
              <ActionPill icon={<Wallet size={16} />}>{wallet ? "Continue onboarding" : "Connect wallet"}</ActionPill>
            </button>
            <a href="#top" className={styles.miniBrand} aria-label="Pharos Welcome, back to top">Pharos<span> Welcome</span></a>
          </div>
          <span className={styles.topLabel}>Atlantic Testnet</span>
          <Link className={styles.pill + " " + styles.topDemo} href="/demo">
            <ActionPill icon={<ArrowUpRight size={16} />}>Demo</ActionPill>
          </Link>
          <WelcomeMenu />
        </nav>
      </header>

      <main id="main">
      <div ref={stage} className={styles.stage}>
        <WelcomeScene stageRef={stage} onFallback={setMediaFallback} />
        <section className={styles.hero} id="top" aria-labelledby="welcome-wordmark">
          <WelcomeStill variant="hero" className={styles.heroStill} fallback={mediaFallback} />
          <div className={styles.heroFrame}>
            <h1 id="welcome-wordmark" className={styles.wordmark} aria-label="Pharos Welcome" tabIndex={-1}>
              <span className={styles.wordFirst} aria-hidden="true"><Letters text="Pharos" /></span>
              <span className={styles.brandMark} aria-hidden="true"><Waves /></span>
              <span className={styles.wordSecond} aria-hidden="true"><Letters text="WELCOME" offset={6} /></span>
            </h1>
            <div className={styles.heroCopy}>
              <p className={styles.promise}>Get started on Pharos without needing gas tokens.</p>
              <p className={styles.heroDetails}>{showPlayground
                ? "Connect a test wallet, register on Atlantic and run a sponsored contract test."
                : "Connect a test wallet and check which actions the sponsor can cover."}</p>
              <Link href="/demo" className={styles.mobileDemo}>Demo <ArrowUpRight size={15} aria-hidden="true" /></Link>
            </div>
            <a className={styles.chainTag} href={ATLANTIC_EXPLORER} target="_blank" rel="noreferrer">
              <span>Atlantic · 688689</span><ArrowUpRight size={16} aria-hidden="true" />
            </a>
          </div>
        </section>

        <section ref={story} className={styles.story} id="how-it-works" aria-label="How gasless onboarding works">
          <div className={styles.storyFrame}>
            <article className={styles.activation}>
              <p className={styles.chapterNumber} aria-hidden="true">01 /</p>
              <h2 id="activation-heading" tabIndex={-1}>Activate once.</h2>
              <p>If your test wallet is new, request a one-time PHRS grant to activate it on Atlantic. Then sign a transfer to return the unused PHRS.</p>
            </article>
            <article className={styles.sponsorship} id="sponsorship-chapter">
              <p className={styles.chapterNumber} aria-hidden="true">02 /</p>
              <h2>Run gasless.</h2>
              <p>Sign an eligible action with your test wallet. Check the receipt to see who paid and how much sponsorship remains.</p>
            </article>
            <div className={styles.storyProgress} aria-hidden="true"><span /><span /></div>
          </div>
          <WelcomeStill variant="story" className={styles.storyStill} fallback={mediaFallback} />
        </section>
      </div>

      <div className={styles.bottomBar}>
        <a href="#how-it-works" className={styles.pill}>
          <ActionPill icon={<ArrowDown size={17} />}>How it works</ActionPill>
        </a>
        <div className={styles.advance}>
          <button type="button" aria-label="Next section" aria-keyshortcuts="Space" onClick={nextSection}>Next section <ChevronDown size={14} aria-hidden="true" /></button>
          <kbd aria-hidden="true">Space</kbd>
        </div>
        <a href="#onboarding" className={styles.indexLink}>First actions <ArrowUpRight size={17} aria-hidden="true" /></a>
      </div>

      <section ref={actions} className={styles.actions} id="onboarding" aria-labelledby="onboarding-heading">
        <WelcomeActions showPlayground={showPlayground} />
        <div className={styles.walletStrip}>
          <WalletSummary check={check} horizontal />
          <Link className="button button-primary" href="/demo">{wallet ? "Continue onboarding" : "Open live onboarding"} <ArrowRight size={17} aria-hidden="true" /></Link>
        </div>
      </section>
      </main>
      <WelcomeFooter />
      <WalletDialog open={walletOpen} onClose={() => setWalletOpen(false)} />
    </div>
  );
}

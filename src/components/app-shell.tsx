"use client";

import { ArrowUpRight, ShieldCheck, Waves } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { ATLANTIC_EXPLORER } from "../lib/network";

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (pathname === "/") return children;

  return (
    <div className="site-shell">
      <a className="skip-link" href="#main">Skip to content</a>
      <header className="topbar">
        <div className="container topbar-inner">
          <Link className="wordmark" href="/" aria-label="Pharos Welcome home">
            <span className="wordmark-icon"><Waves aria-hidden="true" size={19} strokeWidth={2.1} /></span>
            <span>Pharos <span className="wordmark-secondary">Welcome</span></span>
          </Link>
          <nav className="primary-nav" aria-label="Main navigation">
            <Link href="/" aria-current={pathname === "/" ? "page" : undefined}>Onboarding</Link>
            <Link href="/demo" aria-current={pathname === "/demo" ? "page" : undefined}>Demo</Link>
          </nav>
          <Link className="console-link" href="/admin" aria-label="Sponsor console" aria-current={pathname === "/admin" ? "page" : undefined}>
            <ShieldCheck size={16} aria-hidden="true" /> <span>Sponsor console</span>
          </Link>
        </div>
      </header>
      <main id="main" className="container main-content">{children}</main>
      <footer className="site-footer">
        <div className="container footer-inner">
          <span><Waves size={15} aria-hidden="true" /> Pharos Welcome</span>
          <a href={ATLANTIC_EXPLORER} target="_blank" rel="noreferrer">
            Atlantic explorer <ArrowUpRight size={14} aria-hidden="true" />
          </a>
        </div>
      </footer>
    </div>
  );
}

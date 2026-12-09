import type { Metadata } from "next";
import type { ReactNode } from "react";
import "@fontsource-variable/instrument-sans";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/barlow-condensed/latin-600.css";
import "./globals.css";
import { AppShell } from "../components/app-shell";
import { WalletProvider } from "../components/wallet-provider";

export const metadata: Metadata = {
  title: { default: "Pharos Welcome", template: "%s · Pharos Welcome" },
  description: "Get started on Pharos Atlantic without needing gas tokens.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a className="skip-link" href="#main">Skip to content</a>
        <WalletProvider>
          <AppShell>{children}</AppShell>
        </WalletProvider>
      </body>
    </html>
  );
}

import { defineChain } from "viem";

export const ATLANTIC_RPC = "https://atlantic.dplabs-internal.com";
export const ATLANTIC_EXPLORER = "https://atlantic.pharosscan.xyz";
export const ATLANTIC_CHAIN_ID = 688689;
export const SPONSOR_REGISTRY = "0x6971878d08a820dcd2ac83a879752788ade4f6c5";
export const FAUCET_SPONSOR = "0x0873e89858d3b08da1b7bd63a8846a12ffdb1356";

export const atlantic = defineChain({
  id: ATLANTIC_CHAIN_ID,
  name: "Pharos Atlantic Testnet",
  nativeCurrency: { name: "Pharos", symbol: "PHRS", decimals: 18 },
  rpcUrls: { default: { http: [ATLANTIC_RPC] } },
  blockExplorers: { default: { name: "PharosScan", url: ATLANTIC_EXPLORER } },
  testnet: true,
});

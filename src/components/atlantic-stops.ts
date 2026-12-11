export const atlanticStops = [
  {
    id: "connect",
    title: "Connect",
    description: "Create a testnet wallet or open an encrypted Atlantic keyfile.",
  },
  {
    id: "prepare",
    title: "Prepare",
    description: "Check your PHRS balance and activate your test wallet if needed.",
  },
  {
    id: "register",
    title: "Register",
    description: "Sign a sponsored transaction to register your wallet on Atlantic.",
  },
  {
    id: "verify",
    title: "Verify",
    description: "Open your transaction in Atlantic Explorer and check your remaining allowance.",
  },
] as const;

export type AtlanticStep = (typeof atlanticStops)[number]["id"];

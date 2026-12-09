export const atlanticStops = [
  {
    id: "connect",
    title: "Connect",
    description: "Create a testnet wallet or open an encrypted Atlantic keyfile.",
  },
  {
    id: "prepare",
    title: "Prepare",
    description: "Check your PHRS balance and use your sponsor invite if your wallet needs activation.",
  },
  {
    id: "register",
    title: "Register",
    description: "Sign your sponsored registration, then claim the welcome badge.",
  },
  {
    id: "verify",
    title: "Verify",
    description: "Open your transaction in Atlantic Explorer and check your remaining allowance.",
  },
] as const;

export type AtlanticStep = (typeof atlanticStops)[number]["id"];

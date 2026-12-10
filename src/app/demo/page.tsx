import type { Metadata } from "next";
import { OnboardingExperience } from "../../components/onboarding-experience";
import { RegistrationProof } from "../../components/registration-proof";

export const metadata: Metadata = { title: "Judge demo" };

export default function DemoPage() {
  return <OnboardingExperience demo proof={<RegistrationProof />} />;
}

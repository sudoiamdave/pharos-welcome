import type { Metadata } from "next";
import { OnboardingExperience } from "../../components/onboarding-experience";

export const metadata: Metadata = { title: "Judge demo" };

export default function DemoPage() {
  return <OnboardingExperience demo />;
}

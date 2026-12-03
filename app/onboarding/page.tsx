import { Suspense } from "react";
import OnboardingForm from "./OnboardingForm";

export default function OnboardingPage() {
  return (
    <Suspense fallback={<main className="p-4">Loading...</main>}>
      <OnboardingForm />
    </Suspense>
  );
}

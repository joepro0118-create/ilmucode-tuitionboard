import { Suspense } from "react";
import LoginForm from "./LoginForm";

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-screen items-center justify-center bg-[#FBF6EF] p-4 text-sm font-medium text-[#7A6A5E]">
          Loading...
        </main>
      }
    >
      <LoginForm />
    </Suspense>
  );
}

import Link from "next/link";
import { BrandMark } from "@/components/AppHeader";

export default function NotFound() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#FBF6EF] px-5 py-10 text-[#3A2F2A]">
      <div className="card w-full max-w-md p-7 text-center sm:p-8">
        <div className="flex justify-center">
          <BrandMark />
        </div>
        <h1 className="mt-6 text-xl font-extrabold tracking-tight text-[#3A2F2A]">
          Page or room not found
        </h1>
        <p className="mt-2 text-sm text-[#7A6A5E]">
          Check the room link from your tutor, or head back home.
        </p>
        <Link href="/" className="btn btn-primary mt-6 w-full py-2.5">
          Go home
        </Link>
      </div>
    </main>
  );
}

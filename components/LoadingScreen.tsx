import { APP_NAME } from "@/lib/brand";

export default function LoadingScreen() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-[#FBF6EF] px-5 text-[#3A2F2A]">
      <div className="flex flex-col items-center gap-4">
        <div className="flex items-center gap-2.5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#B5532F] text-base font-extrabold text-white shadow-xs">
            T
          </span>
          <span className="text-xl font-extrabold tracking-tight text-[#3A2F2A]">
            {APP_NAME}
          </span>
        </div>

        <div className="flex items-center gap-2.5 text-sm font-semibold text-[#7A6A5E]">
          <span
            className="h-4 w-4 animate-spin rounded-full border-2 border-[#EADFD3] border-t-[#B5532F]"
            aria-hidden="true"
          />
          <span>Loading...</span>
        </div>
      </div>
    </main>
  );
}

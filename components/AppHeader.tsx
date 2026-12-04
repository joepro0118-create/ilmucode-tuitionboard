import { APP_NAME } from "@/lib/brand";
import LogoutButton from "@/components/LogoutButton";

export function BrandMark() {
  return (
    <div className="flex items-center gap-2.5">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#B5532F] text-sm font-extrabold text-white shadow-xs">
        T
      </span>
      <span className="text-base font-extrabold tracking-tight text-[#3A2F2A]">
        {APP_NAME}
      </span>
    </div>
  );
}

export default function AppHeader({
  userName,
  roleLabel,
}: {
  userName: string;
  roleLabel: "Tutor" | "Student";
}) {
  return (
    <header className="mb-8 flex items-center justify-between gap-3">
      <BrandMark />
      <div className="flex items-center gap-2.5 text-sm sm:gap-3">
        <span className="max-w-[140px] truncate font-bold text-[#3A2F2A] sm:max-w-[200px]">
          {userName}
        </span>
        <span className="chip bg-[#EFE7DD] text-[#7A6A5E]">{roleLabel}</span>
        <LogoutButton className="shrink-0 whitespace-nowrap rounded-xl px-2.5 py-1.5 text-xs font-bold text-[#7A6A5E] transition-colors hover:bg-[#EFE7DD] hover:text-[#3A2F2A]" />
      </div>
    </header>
  );
}

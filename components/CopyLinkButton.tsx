"use client";

import { useState } from "react";

export default function CopyLinkButton({
  roomId,
  variant = "default",
}: {
  roomId: string;
  variant?: "default" | "floating";
}) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    const url = `${window.location.origin}/room/${roomId}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API unavailable (e.g. insecure context): show the link instead.
      setCopied(false);
      window.prompt("Copy this room link:", url);
    }
  }

  if (variant === "floating") {
    return (
      <button
        type="button"
        onClick={handleCopy}
        className="rounded-xl border border-[#EADFD3] bg-[#FFFDF9] px-3 py-1.5 text-xs font-semibold text-[#2D241E] transition-colors hover:bg-[#F7EFE6]"
      >
        {copied ? "Copied!" : "Copy room link"}
      </button>
    );
  }

  return (
    <div className="mb-4 flex items-center gap-2">
      <button type="button" onClick={handleCopy} className="border bg-black p-2 text-white">
        Copy room link
      </button>
      {copied && <span className="text-sm">Copied!</span>}
    </div>
  );
}

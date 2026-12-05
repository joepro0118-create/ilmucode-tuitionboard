"use client";

import { useState } from "react";

export default function CopyLinkButton({
  roomId,
  variant = "default",
  label = "Copy room link",
}: {
  roomId: string;
  variant?: "default" | "floating";
  label?: string;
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
        className="btn btn-secondary px-3.5 py-2 text-xs"
      >
        {copied ? "Copied!" : label}
      </button>
    );
  }

  return (
    <div className="mb-4 flex items-center gap-2">
      <button
        type="button"
        onClick={handleCopy}
        className="btn btn-secondary px-3.5 py-2 text-xs"
      >
        {label}
      </button>
      {copied && <span className="text-sm font-medium text-[#2F6842]">Copied!</span>}
    </div>
  );
}

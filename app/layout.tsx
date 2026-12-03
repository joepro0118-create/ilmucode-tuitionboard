import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "TuitionBoard",
  description: "Live tuition whiteboard with a private AI second opinion and a Mistake Vault.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body
        suppressHydrationWarning
        className="min-h-screen bg-white text-black antialiased"
      >
        {children}
      </body>
    </html>
  );
}

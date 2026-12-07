import type { Metadata } from "next";
import { Nunito } from "next/font/google";
import "./globals.css";

const nunito = Nunito({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
  variable: "--font-nunito",
  display: "swap",
});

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
    <html lang="en" className={nunito.variable}>
      <body
        suppressHydrationWarning
        className="min-h-screen bg-[#FBF6EF] text-[#3A2F2A] antialiased font-[family-name:var(--font-nunito),system-ui,sans-serif]"
      >
        {children}
      </body>
    </html>
  );
}

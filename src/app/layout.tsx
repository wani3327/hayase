import type { ReactNode } from "react";
import "./globals.css";
export const metadata = { title: "Hayase · 가계부", robots: { index: false, follow: false } };
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ko">
      <body>{children}</body>
    </html>
  );
}

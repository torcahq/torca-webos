import type { Metadata } from "next";

import { BRAND } from "@/ui/brand";

import "./globals.css";

export const metadata: Metadata = {
  title: BRAND,
  description: "See and steer your torca queues, tickets and machines.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full">{children}</body>
    </html>
  );
}

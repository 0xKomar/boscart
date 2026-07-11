import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Parcel — agentic shopping concierge",
  description: "A trustworthy, multimodal shopping workflow with verified checkout.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

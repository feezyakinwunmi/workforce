import type { Metadata } from "next";
import { SIGN_NAME } from "@/lib/sign/paths";

export const metadata: Metadata = {
  icons: { icon: "/icon-sign.svg" },
  title: { default: `${SIGN_NAME}: sign any PDF in seconds`, template: `%s · ${SIGN_NAME}` },
  description: "Draw, type or upload your signature, place it on any PDF and download it. Free, and your document never leaves your phone or computer.",
};

export default function SignLayout({ children }: { children: React.ReactNode }) {
  return children;
}

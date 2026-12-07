import Link from "next/link";
import { headers } from "next/headers";
import { FeedbackButton } from "@/components/feedback";
import { LogoMark } from "@/components/logo";
import { ThemeToggle } from "@/components/theme-toggle";
import { OPERATOR_NAME } from "@/lib/config";
import { getMeetUser } from "@/lib/meet/server";
import { SIGN_NAME, signBase } from "@/lib/sign/paths";
import type { SavedSignature } from "./actions";
import { Signer } from "./signer";

/**
 * Workbase Sign (7 Dec 2026): one page. Anyone can open a PDF (or a photo of a document),
 * add a signature, initials, the date or text, and download the signed PDF. Signing happens
 * in the browser; the document is never uploaded. Signed-in people can save signatures.
 */
export default async function SignPage() {
  const h = await headers();
  const base = signBase(h.get("x-forwarded-host") ?? h.get("host"));
  const home = base || "/";
  const { supabase, user, name } = await getMeetUser();

  let saved: SavedSignature[] = [];
  if (user) {
    const { data } = await supabase.from("sign_signatures").select("id, kind, image").order("created_at", { ascending: false });
    saved = (data ?? []) as SavedSignature[];
  }

  return (
    <div className="flex min-h-dvh flex-col bg-canvas">
      <header className="border-b border-slate-200 bg-surface/80 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Link href={home} className="flex items-center gap-2 font-display text-lg font-bold text-slate-900">
            <LogoMark tile product="sign" className="h-8 w-8" />
            <span>
              <span className="hidden sm:inline">Workbase </span><span className="text-brand-600 dark:text-brand-700">Sign</span>
            </span>
          </Link>
          <nav className="flex items-center gap-1 text-sm sm:gap-2">
            {user && (
              <FeedbackButton product="workbase" className="hidden rounded-lg px-2.5 py-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900 sm:block">
                Feedback
              </FeedbackButton>
            )}
            <span className="hidden sm:block"><ThemeToggle /></span>
            {user ? (
              <form action="/auth/signout" method="post">
                <button className="btn-secondary btn-sm">Log out</button>
              </form>
            ) : (
              <>
                <Link href={`/login?next=${encodeURIComponent(home)}`} className="rounded-lg px-2.5 py-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900">Sign in</Link>
                <Link href={`/signup?next=${encodeURIComponent(home)}`} className="btn-primary btn-sm">Create account</Link>
              </>
            )}
          </nav>
        </div>
      </header>

      <main className="flex-1">
        <Signer signedIn={Boolean(user)} name={name ?? ""} initialSaved={saved} loginHref={`/login?next=${encodeURIComponent(home)}`} />
      </main>

      <footer className="border-t border-slate-200">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-8 text-sm text-slate-500 sm:px-6">
          <span>
            {SIGN_NAME} is part of <a className="font-medium text-slate-700 hover:text-brand-700" href={process.env.NEXT_PUBLIC_SITE_URL || "/"}>Workbase</a>, with{" "}
            <a className="font-medium text-slate-700 hover:text-brand-700" href={process.env.NEXT_PUBLIC_FORMS_URL || "/forms"}>Forms</a>,{" "}
            <a className="font-medium text-slate-700 hover:text-brand-700" href={process.env.NEXT_PUBLIC_MEET_URL || "/meet"}>Meet</a> and{" "}
            <a className="font-medium text-slate-700 hover:text-brand-700" href={process.env.NEXT_PUBLIC_BOOK_URL || "/book"}>Book</a>.
          </span>
          <Link className="hover:text-slate-900" href="/privacy">Privacy</Link>
          <Link className="hover:text-slate-900" href="/terms">Terms</Link>
          <span className="ml-auto">© {new Date().getFullYear()} {OPERATOR_NAME}</span>
        </div>
      </footer>
    </div>
  );
}

import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { ADMIN_PASSTHROUGH, isAdminHost } from "@/lib/admin/paths";
import { BOOK_PASSTHROUGH, isBookHost } from "@/lib/book/paths";
import { FORMS_PASSTHROUGH, isFormsHost } from "@/lib/forms/paths";
import { appUrl, HOME_PASSTHROUGH, homeUrl, isHomeHost } from "@/lib/home/paths";
import { isMeetHost, MEET_PASSTHROUGH } from "@/lib/meet/paths";
import { isPadiHost, PADI_PASSTHROUGH } from "@/lib/padi/paths";
import { isSignHost, SIGN_PASSTHROUGH } from "@/lib/sign/paths";
import { safeNext } from "@/lib/utils";

const PROTECTED = ["/dashboard", "/onboarding"];
const AUTH_PAGES = ["/login", "/signup", "/forgot-password"];

/** Refreshes the Supabase session cookie on every request and guards private pages. */
/**
 * The old Vercel addresses, retired on 26 Nov 2026 (Femi: "no one should use the vercel again").
 *
 * Each one now forwards to its workbasecore.com address with the same path and query, so old
 * links in WhatsApp chats, emails, installed desktop apps and bookmarks still land in the right
 * place, but nobody ever stays on a vercel.app address. 308 = "moved for good", and it keeps the
 * request method, so a stray POST (an old webhook) is forwarded as a POST.
 *
 * Preview builds (workforce-git-….vercel.app) are not in this list, so they keep working for tests.
 */
const RETIRED_HOSTS: Record<string, string> = {
  "phantomire-workforce.vercel.app": "https://app.workbasecore.com",
  "workbase-meet.vercel.app": "https://meet.workbasecore.com",
  "workbase-book.vercel.app": "https://book.workbasecore.com",
  "workbase-forms.vercel.app": "https://forms.workbasecore.com",
  "workbase-admin.vercel.app": "https://admin.workbasecore.com",
};

export async function updateSession(request: NextRequest) {
  // Retired address: forward before doing anything else (no session work needed).
  const retired = RETIRED_HOSTS[(request.headers.get("host") ?? "").toLowerCase()];
  if (retired) {
    const { pathname, search } = request.nextUrl;
    return NextResponse.redirect(`${retired}${pathname}${search}`, 308);
  }

  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  // Do not put code between createServerClient and getClaims: it keeps the session fresh
  // (an expired token is renewed here and the new cookie is written to the response).
  const { data } = await supabase.auth.getClaims();
  // Meet guests sign in anonymously: they count as signed out for the dashboard and login pages.
  const user = data?.claims?.sub && !data.claims.is_anonymous ? data.claims : null;

  const path = request.nextUrl.pathname;
  const host = request.headers.get("host");

  // The parent site (workbasecore.com): "/" shows the page for all products, a few shared pages
  // stay, and any other path (an old /dashboard or /invite link) moves to the app's address.
  if (isHomeHost(host)) {
    if (path === "/") {
      const url = request.nextUrl.clone();
      url.pathname = "/home";
      const rewritten = NextResponse.rewrite(url, { request });
      response.cookies.getAll().forEach((c) => rewritten.cookies.set(c));
      return rewritten;
    }
    if (!HOME_PASSTHROUGH.test(path) && appUrl()) {
      return NextResponse.redirect(new URL(path + request.nextUrl.search, appUrl()), 308);
    }
    if (HOME_PASSTHROUGH.test(path)) return response;
  }

  // "/home" on any other address: send people to the real parent address.
  if (path === "/home" && homeUrl() && !isHomeHost(host)) {
    return NextResponse.redirect(new URL("/", homeUrl()), 308);
  }

  if (!user && PROTECTED.some((p) => path.startsWith(p))) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = `?next=${encodeURIComponent(path + request.nextUrl.search)}`;
    return NextResponse.redirect(url);
  }

  if (user && AUTH_PAGES.some((p) => path.startsWith(p))) {
    const url = request.nextUrl.clone();
    return NextResponse.redirect(new URL(safeNext(request.nextUrl.searchParams.get("next")), request.url));
  }

  // The Meet address serves the /meet pages at its root (workbase-meet…/abc-defg-hij → /meet/abc-defg-hij).
  if (isMeetHost(request.headers.get("host")) && !MEET_PASSTHROUGH.test(path)) {
    const url = request.nextUrl.clone();
    url.pathname = `/meet${path === "/" ? "" : path}`;
    const rewritten = NextResponse.rewrite(url, { request });
    response.cookies.getAll().forEach((c) => rewritten.cookies.set(c));
    return rewritten;
  }

  // The Book address serves the /book pages at its root (workbase-book…/femi → /book/femi).
  if (isBookHost(request.headers.get("host")) && !BOOK_PASSTHROUGH.test(path)) {
    const url = request.nextUrl.clone();
    url.pathname = `/book${path === "/" ? "" : path}`;
    const rewritten = NextResponse.rewrite(url, { request });
    response.cookies.getAll().forEach((c) => rewritten.cookies.set(c));
    return rewritten;
  }

  // The Forms address serves the /forms pages at its root (workbase-forms…/f/abcd2345 → /forms/f/abcd2345).
  if (isFormsHost(request.headers.get("host")) && !FORMS_PASSTHROUGH.test(path)) {
    const url = request.nextUrl.clone();
    url.pathname = `/forms${path === "/" ? "" : path}`;
    const rewritten = NextResponse.rewrite(url, { request });
    response.cookies.getAll().forEach((c) => rewritten.cookies.set(c));
    return rewritten;
  }

  // The Bizz Padi address serves the /padi pages at its root (bizzpadi…/setup → /padi/setup).
  if (isPadiHost(request.headers.get("host")) && !PADI_PASSTHROUGH.test(path)) {
    const url = request.nextUrl.clone();
    url.pathname = `/padi${path === "/" ? "" : path}`;
    const rewritten = NextResponse.rewrite(url, { request });
    response.cookies.getAll().forEach((c) => rewritten.cookies.set(c));
    return rewritten;
  }

  // The Sign address serves the /sign page at its root (sign.workbasecore.com → /sign).
  if (isSignHost(request.headers.get("host")) && !SIGN_PASSTHROUGH.test(path)) {
    const url = request.nextUrl.clone();
    url.pathname = `/sign${path === "/" ? "" : path}`;
    const rewritten = NextResponse.rewrite(url, { request });
    response.cookies.getAll().forEach((c) => rewritten.cookies.set(c));
    return rewritten;
  }

  // The owner console's address serves the /admin pages at its root (workbase-admin…/companies → /admin/companies).
  if (isAdminHost(request.headers.get("host")) && !ADMIN_PASSTHROUGH.test(path)) {
    const url = request.nextUrl.clone();
    url.pathname = `/admin${path === "/" ? "" : path}`;
    const rewritten = NextResponse.rewrite(url, { request });
    response.cookies.getAll().forEach((c) => rewritten.cookies.set(c));
    return rewritten;
  }

  return response;
}

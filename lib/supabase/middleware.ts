import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { getPublishableKey, getSupabaseUrl } from "@/lib/supabase/keys";

/**
 * Vercel returns 504 MIDDLEWARE_INVOCATION_TIMEOUT if routing middleware
 * is still running at 25s. A paused Supabase project removes its DNS
 * record, and `getUser()` then hangs on that lookup. Abort well before
 * the platform limit and continue as signed-out.
 */
const AUTH_FETCH_TIMEOUT_MS = 4_000;

function fetchWithTimeout(input: RequestInfo | URL, init?: RequestInit) {
  const timeoutSignal = AbortSignal.timeout(AUTH_FETCH_TIMEOUT_MS);
  const signal =
    init?.signal && typeof AbortSignal.any === "function"
      ? AbortSignal.any([init.signal, timeoutSignal])
      : timeoutSignal;
  return fetch(input, { ...init, signal });
}

function applySession(response: NextResponse, sessionResponse: NextResponse) {
  sessionResponse.cookies.getAll().forEach((cookie) => {
    response.cookies.set(cookie);
  });
  for (const header of ["cache-control", "expires", "pragma"] as const) {
    const value = sessionResponse.headers.get(header);
    if (value) response.headers.set(header, value);
  }
  return response;
}

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });
  const pathname = request.nextUrl.pathname;

  // Vercel Cron sends CRON_SECRET. The route checks that itself.
  if (pathname.startsWith("/api/cron")) {
    return supabaseResponse;
  }

  let signedIn = false;

  try {
    const supabase = createServerClient(getSupabaseUrl(), getPublishableKey(), {
      global: { fetch: fetchWithTimeout },
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet, headers) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options),
          );
          Object.entries(headers).forEach(([key, value]) =>
            supabaseResponse.headers.set(key, value),
          );
        },
      },
    });

    // Verifies the JWT locally when the project uses asymmetric keys,
    // and only calls Auth when the token must be refreshed or the
    // project still signs with the shared secret.
    const { data, error } = await supabase.auth.getClaims();
    if (error) {
      console.warn("[auth] getClaims failed:", error.message);
    }
    signedIn = Boolean(data?.claims?.sub);
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    const timedOut = name === "TimeoutError" || name === "AbortError";
    console.warn(
      timedOut
        ? `[auth] Supabase auth timed out after ${AUTH_FETCH_TIMEOUT_MS}ms`
        : "[auth] Supabase auth failed",
      error instanceof Error ? error.message : error,
    );
  }

  const isProtected =
    pathname.startsWith("/dashboard") || pathname.startsWith("/api");

  if (!signedIn && isProtected) {
    if (pathname.startsWith("/api")) {
      return applySession(
        NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
        supabaseResponse,
      );
    }
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname);
    return applySession(NextResponse.redirect(url), supabaseResponse);
  }

  if (signedIn && (pathname === "/login" || pathname === "/")) {
    const url = request.nextUrl.clone();
    url.pathname = "/dashboard";
    return applySession(NextResponse.redirect(url), supabaseResponse);
  }

  if (!signedIn && pathname === "/") {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    return applySession(NextResponse.redirect(url), supabaseResponse);
  }

  return supabaseResponse;
}

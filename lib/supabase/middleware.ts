import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { getPublishableKey, getSupabaseUrl } from "@/lib/supabase/keys";

/**
 * Vercel Edge proxy/middleware must finish well under 25s. A paused Supabase
 * project removes DNS; fetch abort does not always cancel DNS, so use a hard
 * wall-clock cap and skip Auth calls when there is no session cookie.
 */
const AUTH_HARD_TIMEOUT_MS = 3_500;
const AUTH_FETCH_TIMEOUT_MS = 3_000;

/** Supabase SSR cookie names: sb-<ref>-auth-token and .0, .1 chunks */
const SUPABASE_AUTH_COOKIE = /^sb-[\w-]+-auth-token(\.\d+)?$/;

function fetchWithTimeout(input: RequestInfo | URL, init?: RequestInit) {
  const timeoutSignal = AbortSignal.timeout(AUTH_FETCH_TIMEOUT_MS);
  const signal =
    init?.signal && typeof AbortSignal.any === "function"
      ? AbortSignal.any([init.signal, timeoutSignal])
      : timeoutSignal;
  return fetch(input, { ...init, signal });
}

function hasSupabaseAuthCookie(request: NextRequest) {
  return request.cookies
    .getAll()
    .some((cookie) => SUPABASE_AUTH_COOKIE.test(cookie.name));
}

function clearSupabaseAuthCookies(
  request: NextRequest,
  response: NextResponse,
) {
  for (const { name } of request.cookies.getAll()) {
    if (SUPABASE_AUTH_COOKIE.test(name)) {
      response.cookies.set(name, "", { maxAge: 0, path: "/" });
    }
  }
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

async function withHardTimeout<T>(
  ms: number,
  promise: Promise<T>,
): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });
  const pathname = request.nextUrl.pathname;

  if (pathname.startsWith("/api/cron")) {
    return supabaseResponse;
  }

  let signedIn = false;
  let authTimedOut = false;

  if (hasSupabaseAuthCookie(request)) {
    try {
      const supabase = createServerClient(
        getSupabaseUrl(),
        getPublishableKey(),
        {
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
        },
      );

      const result = await withHardTimeout(
        AUTH_HARD_TIMEOUT_MS,
        supabase.auth.getClaims(),
      );

      if (result === undefined) {
        authTimedOut = true;
        console.warn(
          `[auth] Supabase auth exceeded ${AUTH_HARD_TIMEOUT_MS}ms — treating as signed out`,
        );
      } else {
        const { data, error } = result;
        if (error) {
          console.warn("[auth] getClaims failed:", error.message);
        }
        signedIn = Boolean(data?.claims?.sub);
      }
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
  }

  const stripStaleSession = (response: NextResponse) => {
    if (authTimedOut) {
      clearSupabaseAuthCookies(request, response);
    }
    return response;
  };

  const isProtected =
    pathname.startsWith("/dashboard") || pathname.startsWith("/api");

  if (!signedIn && isProtected) {
    if (pathname.startsWith("/api")) {
      return stripStaleSession(
        applySession(
          NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
          supabaseResponse,
        ),
      );
    }
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname);
    return stripStaleSession(
      applySession(NextResponse.redirect(url), supabaseResponse),
    );
  }

  if (signedIn && (pathname === "/login" || pathname === "/")) {
    const url = request.nextUrl.clone();
    url.pathname = "/dashboard";
    return applySession(NextResponse.redirect(url), supabaseResponse);
  }

  if (!signedIn && pathname === "/") {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    return stripStaleSession(
      applySession(NextResponse.redirect(url), supabaseResponse),
    );
  }

  return stripStaleSession(supabaseResponse);
}
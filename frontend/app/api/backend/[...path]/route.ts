const API_ORIGIN = process.env.API_ORIGIN || "https://learning-marketplace-api-v2.onrender.com";

type RouteContext = { params: Promise<{ path: string[] }> };

async function proxy(request: Request, context: RouteContext) {
  const { path } = await context.params;
  const incoming = new URL(request.url);
  const upstreamPath = path.map(encodeURIComponent).join("/");
  const target = new URL(`/api/v1/${upstreamPath}${upstreamPath.endsWith("/") ? "" : "/"}`, API_ORIGIN);
  target.search = incoming.search;

  const headers = new Headers();
  for (const name of ["accept", "authorization", "content-type"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  // The backend runs with Django's SSL redirect enabled in production. This
  // hop is plain HTTP on a private Docker network, so tell Django the public
  // request was HTTPS (Caddy terminates TLS in front of Next.js).
  headers.set("x-forwarded-proto", "https");
  const forwardedHost = request.headers.get("x-forwarded-host") || request.headers.get("host");
  if (forwardedHost) headers.set("x-forwarded-host", forwardedHost);
  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor) headers.set("x-forwarded-for", forwardedFor);

  const method = request.method.toUpperCase();
  const body = method === "GET" || method === "HEAD" ? undefined : await request.arrayBuffer();

  try {
    const upstream = await fetch(target, {
      method,
      headers,
      body,
      cache: "no-store",
      // Resolve upstream 307/308 redirects inside the server proxy. Android HttpURLConnection
      // does not consistently replay POST bodies across these redirects, which can make
      // token login appear as an empty-response failure.
      redirect: "follow",
    });
    const responseHeaders = new Headers();
    for (const name of ["content-type", "content-disposition", "content-length", "cache-control", "www-authenticate"]) {
      const value = upstream.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders,
    });
  } catch {
    return Response.json(
      { detail: "The learning service is temporarily unreachable. Please try again." },
      { status: 502 },
    );
  }
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
export const OPTIONS = proxy;

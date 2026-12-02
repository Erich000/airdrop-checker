// Stable HTTPS front for the relayer: Cloudflare terminates TLS and proxies to the
// origin, so the page keeps one fixed origin even when the box's address changes.
// A shared token proves the request came through this proxy, not straight at the origin.

const ALLOWED_PATHS = new Set(["/prepare", "/authorize", "/execute", "/health"]);

function cors(origin) {
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-headers": "content-type",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-max-age": "600",
    vary: "origin",
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("origin") || "";
    const allowList = (env.ALLOWED_ORIGIN || "").split(",").map((s) => s.trim()).filter(Boolean);
    const originOk = !origin || allowList.includes(origin);

    if (request.method === "OPTIONS") {
      if (!originOk) return new Response(null, { status: 403 });
      return new Response(null, { status: 204, headers: cors(origin || allowList[0] || "*") });
    }
    if (!originOk) return new Response("origin not allowed", { status: 403 });

    const path = url.pathname.replace(/^\/relay/, "") || "/";
    if (!ALLOWED_PATHS.has(path)) return new Response("not found", { status: 404 });

    const headers = new Headers();
    const contentType = request.headers.get("content-type");
    if (contentType) headers.set("content-type", contentType);
    headers.set("x-relay-token", env.RELAY_TOKEN || "");

    let upstreamResponse;
    try {
      upstreamResponse = await fetch(env.UPSTREAM + path, {
        method: request.method,
        headers,
        body: request.method === "GET" ? undefined : await request.text(),
        redirect: "manual",
      });
    } catch {
      return new Response(JSON.stringify({ error: "relayer unreachable" }), {
        status: 502,
        headers: { "content-type": "application/json", ...cors(origin || allowList[0] || "*") },
      });
    }

    const body = await upstreamResponse.text();
    return new Response(body, {
      status: upstreamResponse.status,
      headers: {
        "content-type": upstreamResponse.headers.get("content-type") || "application/json",
        "cache-control": "no-store",
        ...cors(origin || allowList[0] || "*"),
      },
    });
  },
};

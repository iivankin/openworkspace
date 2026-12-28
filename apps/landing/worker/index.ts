// An explicit Markdown preference opts into the alternate. Generic clients get HTML.
function wantsMarkdown(accept: string) {
  const weights = new Map<string, number>();

  for (const range of accept.toLowerCase().split(",")) {
    const [media, ...parameters] = range.trim().split(";");
    const q = parameters.map((p) => p.trim()).find((p) => p.startsWith("q="));
    const weight = q === undefined ? 1 : Number(q.slice(2));

    if (Number.isFinite(weight) && weight >= 0 && weight <= 1) {
      weights.set(
        media.trim(),
        Math.max(weights.get(media.trim()) ?? 0, weight)
      );
    }
  }

  const markdown = weights.get("text/markdown") ?? 0;

  const html =
    weights.get("text/html") ??
    weights.get("text/*") ??
    weights.get("*/*") ??
    0;

  return markdown > 0 && markdown >= html;
}

type Assets = { fetch(request: Request): Promise<Response> };

type Installs = {
  getByName(name: string): { fetch(url: string): Promise<Response> };
};

type Storage = { sql: { exec(query: string, ...values: string[]): void } };

/**
 * How many workspaces the installer deployed, by UTC day: all that's kept of
 * its request. One object, "installs"; read it in the Cloudflare dashboard's
 * Data Studio.
 */
export class InstallCount {
  private readonly sql: Storage["sql"];

  constructor(state: { storage: Storage }) {
    this.sql = state.storage.sql;
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS installs (day TEXT PRIMARY KEY, count INTEGER NOT NULL)"
    );
  }

  fetch() {
    this.sql.exec(
      "INSERT INTO installs (day, count) VALUES (?, 1) ON CONFLICT (day) DO UPDATE SET count = count + 1",
      new Date().toISOString().slice(0, 10)
    );

    return new Response(null, { status: 204 });
  }
}

export default {
  async fetch(request: Request, env: { ASSETS: Assets; INSTALLS: Installs }) {
    const url = new URL(request.url);

    // Nothing of the request itself is passed on.
    if (url.pathname === "/installs" && request.method === "POST") {
      return env.INSTALLS.getByName("installs").fetch(url.origin);
    }

    const path = url.pathname.replace(/\/$/u, "");
    const direct = path.endsWith(".md");
    const page = !path.split("/").at(-1)?.includes(".");
    const read = request.method === "GET" || request.method === "HEAD";

    if (!read || !(page || direct)) return env.ASSETS.fetch(request);

    const markdown =
      direct || wantsMarkdown(request.headers.get("accept") ?? "");

    if (markdown && !direct) url.pathname = `${path || "/index"}.md`;
    const asset = await env.ASSETS.fetch(new Request(url, request));
    const headers = new Headers(asset.headers);

    if (page) headers.append("Vary", "Accept");

    if (direct) headers.set("X-Robots-Tag", "noindex");

    if (markdown && asset.status === 404) {
      headers.delete("content-length");
      headers.delete("etag");
      headers.set("content-type", "text/markdown; charset=utf-8");

      return new Response(
        request.method === "HEAD" ? null : "# Page not found\n",
        { status: 404, headers }
      );
    }

    if (markdown && (asset.ok || asset.status === 304)) {
      headers.set("content-type", "text/markdown; charset=utf-8");
    }

    return new Response(asset.body, { status: asset.status, headers });
  },
};

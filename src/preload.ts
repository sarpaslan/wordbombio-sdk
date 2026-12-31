import { posix } from "node:path";

const TAGS = /<!--[\s\S]*?(?:-->|$)|<(?:textarea|title|style)\b[\s\S]*?<\/(?:textarea|title|style)\s*>|<script\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)(?:<\/script\s*>|$)|<([a-z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
const STATIC = /^[ \t]*(?:\/\/.*|\/\*[\s\S]*?\*\/)|(?<![@\w$.])(?:import|export)\s*(?:[\w$*{}\s,]{1,5000}?\bfrom\s*)?(["'])(\.{1,2}\/[^"'\n?#]+)\1/gm;
const MODULE = /\.m?js$/;
const MOST = 200;

function attribute(tag: string, name: string): string | null {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3] ?? "") : null;
}

function imports(code: string): string[] {
  return Array.from(code.matchAll(STATIC), (m) => m[2] ?? "").filter(Boolean);
}

export function withPreloads(page: string, html: string, files: ReadonlyMap<string, Uint8Array>, library: string | null): string {
  const home = posix.dirname(page);
  const listed = new Set<string>();
  const queue: string[] = [];
  let at = -1;
  for (const m of html.matchAll(TAGS)) {
    const [, tag, body = "", name = "", about = ""] = m;
    const other = name.toLowerCase();
    if (other === "base") return html;
    if (other === "link") {
      const href = attribute(about, "href");
      if (href && attribute(about, "rel")?.toLowerCase() === "modulepreload") listed.add(posix.join(home, href));
    }
    if (tag === undefined) continue;
    const type = attribute(tag, "type")?.toLowerCase();
    if (type === "importmap") return html;
    if (type !== "module") continue;
    if (at < 0) at = m.index;
    const src = attribute(tag, "src");
    if (src === null) for (const path of imports(body)) queue.push(posix.join(home, path));
    else if (!/^[a-z]+:|^\//i.test(src)) {
      const p = posix.join(home, src);
      queue.push(p);
      listed.add(p);
    }
  }
  if (at < 0) return html;
  const seen = new Set<string>();
  const found: string[] = [];
  for (const p of queue) {
    const code = files.get(p);
    if (seen.has(p) || !code || !MODULE.test(p)) continue;
    seen.add(p);
    if (!listed.has(p)) found.push(p);
    for (const path of imports(new TextDecoder().decode(code))) queue.push(posix.join(posix.dirname(p), path));
  }
  if (library && files.has(library) && !listed.has(library) && !seen.has(library)) found.push(library);
  if (!found.length) return html;
  const links = found.slice(0, MOST).map((p) => `<link rel="modulepreload" href="${posix.relative(home, p)}">`);
  return html.slice(0, at) + links.join("") + html.slice(at);
}

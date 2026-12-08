// pi-browser-use: a native pi tool that drives the user's real, logged-in
// browser (Firefox over WebDriver BiDi; Arc, Chrome, Edge, Brave, ... over CDP).
// Two layers:
// primitive verbs and a library of named shortcuts that codify multi-step
// flows. Engine lives in core.mjs.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
import { pathToFileURL, fileURLToPath } from "node:url";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";

// jiti injects __dirname (the real extension directory) into the module
// wrapper. Do not declare it here, not even as a type: `pi-bolt compile`
// swaps __dirname for the installed folder only in a module that does not
// declare it, and otherwise the compiled copy points at a deleted staging
// folder and fails to load.

export default async function (pi: ExtensionAPI) {
  // Hot-reload: load the engine fresh on every /reload so engine edits take
  // effect without a full pi restart. A per-load token busts Node's ESM cache,
  // and each engine module propagates the token to its own imports, so the
  // whole graph reloads (not just this entry).
  //
  // Anchor on __dirname, never import.meta.url: under jiti the entry's
  // import.meta.url can be a data: URL, which is not a usable base for locating
  // sibling engine files (it yielded an ENAMETOOLONG path).
  const token = "?v=" + Date.now();
  let dir: string | undefined = typeof __dirname === "string" && __dirname ? __dirname : undefined;
  if (!dir) {
    const rawBase = (import.meta as unknown as { url?: string }).url;
    if (rawBase && rawBase.startsWith("file:")) dir = fileURLToPath(rawBase).replace(/\/[^/]*$/, "");
  }
  if (!dir) throw new Error("pi-browser-use: cannot resolve extension directory");
  // Bun, which runs compiled pi builds such as Pi-Bolt, keys its module cache
  // by file path and ignores the ?v= query, so the token alone would keep
  // serving the engine from the first load. Drop this extension's engine
  // modules from that cache first. Under Node this cache holds no ES modules,
  // so it is a no-op there and the token does the work.
  const real = realpathSync(dir);
  const cache = createRequire(join(real, "index.ts")).cache;
  for (const key of Object.keys(cache ?? {})) {
    if (key.startsWith(real + "/") && key.endsWith(".mjs")) delete cache[key];
  }
  const coreSpec = pathToFileURL(join(dir, "core.mjs")).href + token;
  // jiti rewrites a literal import() into its own cached loader, which ignores
  // the ?v= cache-busting query, so engine edits would not load on /reload.
  // Build the import at runtime so jiti never transforms it: this runs a true
  // native dynamic import, and the per-load token busts Node's ESM cache, so
  // the whole engine graph reloads. Verified against jiti 2.7.0.
  const nativeImport = Function("u", "return import(u)") as (u: string) => Promise<unknown>;
  const { run, ACTIONS, shortcutCatalog } = (await nativeImport(coreSpec)) as {
    run: (params: Record<string, unknown>, opts: unknown) => Promise<{ text: string; details?: unknown; isError?: boolean }>;
    ACTIONS: string[];
    shortcutCatalog: () => string[];
  };
  const catalog: string[] = shortcutCatalog();

  pi.registerTool({
    name: "browser",
    label: "Browser",
    description:
      "Fallback browser control, not a default. Prefer native CLIs/APIs for links and data (notion-cli, linear-cli, gh, the Slack API, fetch_content, web_search); reach for this only when no native tool can reach the resource, the native tool hits a real limit, the task needs the rendered or logged-in page, or the user explicitly asks. " +
      "Drives the user's real, logged-in browser, their system default unless configured otherwise (Firefox over WebDriver BiDi; Arc, Chrome, Edge, Brave, Vivaldi, Chromium, Opera over the Chrome DevTools Protocol; Safari cannot be driven), reusing their tabs, cookies, and logins. " +
      "It only ever acts on its own dedicated tab and never reuses a tab the user opened; the tab record is per pi session and per browser launch, so one session cannot inherit another's tab. `tab` is the explicit handover of one of the user's tabs, and `navigate` will not repoint a handed-over tab without asking. " +
      "Primitives: ensure (start the browser with the debug port), browsers (report which browsers are installed, which is the system default, and which one would be driven; run this first when browser control fails), navigate (opens the agent's own tab), snapshot (list interactive elements with @eN refs), read (page text), click (ref/selector/text), fill (ref/selector + value), eval (JS), screenshot, tabs (list, marks the agent tab), tab (take over a user tab by index/url), close (close only an agent-created tab). " +
      "Shortcuts (hardened multi-step flows): " + catalog.join(" | "),
    promptSnippet:
      "Control the user's logged-in default browser (Firefox, Arc, Chrome, Edge, Brave, ...): primitives (navigate/snapshot/click/fill/read) plus shortcuts (aws-sso-login, wait-for)",
    promptGuidelines: [
      "The browser is a fallback, not the default. For a link or external data, try the native tool first (notion-cli, linear-cli, gh, the Slack API, fetch_content, web_search); use the browser only when no native tool can reach it, the native tool hits a real limit (missing scope, rendered-only value), the task needs an interactive or visual flow, or the user explicitly asks. When you fall back, say in one line why the native path did not fit.",
      "browser primitive workflow: navigate, then snapshot to get @eN refs, then click/fill by ref; use read for page text, wait-for instead of sleeping, and eval for anything the page model cannot express.",
      "Prefer a browser shortcut when one fits the task: aws-sso-login refreshes expired AWS SSO credentials end to end; wait-for blocks until a URL/text/selector appears.",
      "The browser tool never navigates or alters a tab the user already opened; it works in its own tab, and it opens a fresh one rather than reusing whatever is in front. Only use `tab` to adopt one of the user's tabs when the user explicitly asks you to operate on it; navigating an adopted tab away from the page the user had open needs their confirmation. Use `close` when the browser task ends; it closes only the tab this session created, never an adopted tab and never a window of the user's tabs.",
      "When AWS commands fail with expired/missing SSO token, call browser with action aws-sso-login to refresh before retrying.",
      "If browser control fails to connect, run action browsers: it reports the system default browser, which supported browsers are installed, and why the chosen one can or cannot be driven. Safari cannot be driven at all; say so instead of retrying.",
    ],
    parameters: Type.Object({
      action: StringEnum(ACTIONS as [string, ...string[]]),
      url: Type.Optional(Type.String({ description: "URL for navigate, or substring for wait-for" })),
      ref: Type.Optional(Type.String({ description: "Element ref from snapshot, e.g. e12" })),
      selector: Type.Optional(Type.String({ description: "CSS selector for click/fill/wait-for" })),
      text: Type.Optional(Type.String({ description: "Visible text to click, or to wait for" })),
      value: Type.Optional(Type.String({ description: "Value to type for fill" })),
      js: Type.Optional(Type.String({ description: "JavaScript expression for eval" })),
      path: Type.Optional(Type.String({ description: "Output path for screenshot" })),
      limit: Type.Optional(Type.Number({ description: "Max chars for read (default 4000)" })),
      index: Type.Optional(Type.Number({ description: "Tab index for the tab action (from action=tabs)" })),
      timeoutMs: Type.Optional(Type.Number({ description: "Timeout for wait-for (default 15000)" })),
      profile: Type.Optional(Type.String({ description: "AWS profile for aws-sso-login (default from config)" })),
      account: Type.Optional(Type.String({ description: "IdP account email for aws-sso-login (default from config)" })),
      force: Type.Optional(Type.Boolean({ description: "Force aws-sso-login even if the token is still valid" })),
      browser: Type.Optional(
        Type.String({ description: "Browser to drive for ensure/browsers: firefox, firefox-developer, firefox-nightly, nightly, arc, dia, chrome, edge, brave, vivaldi, chromium, opera (default from config, else the system default browser)" }),
      ),
    }),
    async execute(_toolCallId, params, _signal, onUpdate, ctx) {
      const confirm =
        ctx?.hasUI && ctx.ui?.confirm ? (m: string) => ctx.ui.confirm("pi-browser-use", m) : undefined;
      const r = await run(params as Record<string, unknown>, { confirm, onUpdate });
      return {
        content: [{ type: "text", text: r.text }],
        details: r.details ?? {},
        isError: r.isError ?? false,
      };
    },
  });
}

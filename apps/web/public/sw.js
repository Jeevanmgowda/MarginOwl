// Lets the app open without a connection. It only keeps two pages and their code, never a reply from the API.
// The address has the build in it, so every new version of the app installs this worker again.
const PREFIX = "marginowl-";
const CACHE = PREFIX + new URL(location.href).searchParams.get("v");
const REVIEW = "/review";
const READER = "/offline"; // lists the documents saved on this device, and opens them
const FILES = /(?:\/_next\/)?static\/[\w.~/-]+\.(?:m?js|css|woff2)/g;

async function save() {
  const cache = await caches.open(CACHE);
  const pages = new Map();
  const files = new Set();
  const add = (text) => {
    for (const f of text.match(FILES) ?? []) files.add(f.startsWith("/") ? f : `/_next/${f}`);
  };
  for (const path of [REVIEW, READER]) {
    const page = await fetch(path, { cache: "reload" });
    if (!page.ok || page.redirected) throw new Error(`${path} could not be loaded`);
    pages.set(path, page);
    add(await page.clone().text());
  }
  // A set also visits what is added on the way. The PDF viewer is only named inside other files, as it loads later.
  for (const file of files) {
    const response = await fetch(file);
    if (!response.ok) throw new Error(`${file} could not be loaded`);
    if (/\.css$/.test(file)) {
      for (const [, url] of (await response.clone().text()).matchAll(/url\(["']?([^"')]+\.woff2)["']?\)/g)) {
        files.add(new URL(url, new URL(file, location.origin)).pathname);
      }
    } else if (/js$/.test(file)) add(await response.clone().text());
    await cache.put(file, response);
  }
  for (const [path, page] of pages) await cache.put(path, page); // last, so a saved page always has its files
}

/** The saved page that stands in for this address. */
async function standIn(url) {
  const reader = await caches.match(READER);
  if (reader && url.pathname === "/study" && url.searchParams.get("tool") === "notes") return Response.redirect("/offline?notes=1");
  if (reader && url.pathname === "/plan") return Response.redirect("/offline?plan=1");
  if (reader && url.pathname === READER) return reader;
  const document = url.pathname.match(/^\/read\/([\w-]+)$/)?.[1];
  if (reader && document) {
    const query = new URLSearchParams({ doc: document });
    if (url.searchParams.get("page")) query.set("page", url.searchParams.get("page"));
    return Response.redirect(`${READER}?${query}`);
  }
  if (reader && url.pathname.startsWith("/library")) return Response.redirect(READER);
  const review = await caches.match(REVIEW);
  return review && (url.pathname === REVIEW ? review : Response.redirect(REVIEW));
}

async function open(request) {
  const saved = await standIn(new URL(request.url));
  try {
    // A weak connection can hang, and the saved page works as well.
    const wait = saved ? AbortSignal.timeout(5000) : undefined;
    const response = await fetch(request, { signal: wait });
    if (saved && response.status >= 500) return saved;
    if (wait) await response.clone().arrayBuffer();
    return response;
  } catch (error) {
    if (!saved) throw error;
    return saved;
  }
}

self.addEventListener("install", (event) => event.waitUntil(save().then(() => self.skipWaiting())));

self.addEventListener("activate", (event) => {
  const old = (name) => name.startsWith(PREFIX) && name !== CACHE;
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter(old).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

// A reminder was pressed.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window" }).then(([open]) => (open ? open.focus() : self.clients.openWindow("/"))),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  if (request.method !== "GET" || origin !== location.origin || pathname.startsWith("/api/")) return;
  if (request.mode === "navigate") event.respondWith(open(request));
  else if (pathname.startsWith("/_next/static/")) {
    event.respondWith(caches.match(request).then((saved) => saved ?? fetch(request)));
  } else if (pathname.startsWith("/pdfjs/")) {
    // Fonts and tables for some documents. The page saves them together with the first document.
    event.respondWith(fetch(request).catch(async (error) => (await caches.match(request)) ?? Promise.reject(error)));
  }
});

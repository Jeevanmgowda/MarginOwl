// Lets the app open without a connection. It only keeps the review page and its code, never a reply from the API.
// The address has the build in it, so every new version of the app installs this worker again.
const PREFIX = "marginowl-";
const CACHE = PREFIX + new URL(location.href).searchParams.get("v");
const PAGE = "/review";
const FILES = /(?:\/_next\/)?static\/[\w.~/-]+\.(?:js|css|woff2)/g;

async function save() {
  const cache = await caches.open(CACHE);
  const page = await fetch(PAGE, { cache: "reload" });
  if (!page.ok || page.redirected) throw new Error("The review page could not be loaded");
  const html = await page.clone().text();
  const files = new Set((html.match(FILES) ?? []).map((f) => (f.startsWith("/") ? f : `/_next/${f}`)));
  for (const css of [...files].filter((f) => f.endsWith(".css"))) {
    const text = await (await fetch(css)).text();
    for (const [, url] of text.matchAll(/url\(["']?([^"')]+\.woff2)["']?\)/g)) {
      files.add(new URL(url, new URL(css, location.origin)).pathname);
    }
  }
  await cache.addAll([...files]);
  await cache.put(PAGE, page); // last, so a saved page always has its files
}

async function open(request) {
  const isReview = new URL(request.url).pathname === PAGE;
  const saved = await caches.match(PAGE);
  try {
    // A weak connection can hang, and the saved page works as well.
    const wait = saved ? AbortSignal.timeout(5000) : undefined;
    const response = await fetch(request, { signal: wait });
    if (saved && response.status >= 500) return isReview ? saved : Response.redirect(PAGE);
    if (wait) await response.clone().arrayBuffer();
    return response;
  } catch (error) {
    if (!saved) throw error;
    return isReview ? saved : Response.redirect(PAGE);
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

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  if (request.method !== "GET" || origin !== location.origin || pathname.startsWith("/api/")) return;
  if (request.mode === "navigate") event.respondWith(open(request));
  else if (pathname.startsWith("/_next/static/")) {
    event.respondWith(caches.match(request).then((saved) => saved ?? fetch(request)));
  }
});

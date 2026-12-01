/**
 * firebase-messaging-sw.js — FCM Service Worker for background push notifications & offline asset caching.
 *
 * This file must be served from the root path (/firebase-messaging-sw.js).
 * It handles:
 *   1. Offline PWA launch: Cache-first static asset caching (HTML shell, /icons/*, /manifest.json, bundled assets)
 *   2. Background FCM push messages when the app is not in the foreground.
 *
 * Uses Firebase compat SDK (not modular) for service worker compatibility.
 */

/* eslint-disable no-undef */
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js');

// ── Cache Configuration ──────────────────────────────────────────────────────
const CACHE_NAME = 'medimate-static-v2';
const PRECACHE_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.all(
          PRECACHE_ASSETS.map((asset) =>
            fetch(asset, { cache: 'no-cache' })
              .then((response) => {
                if (response && response.status === 200) {
                  return cache.put(asset, response);
                }
              })
              .catch((err) => {
                console.warn('[firebase-messaging-sw.js] Failed to cache asset:', asset, err);
              })
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((cacheNames) =>
        Promise.all(
          cacheNames
            .filter((name) => name !== CACHE_NAME)
            .map((name) => caches.delete(name))
        )
      )
      .then(() => self.clients.claim())
  );
});

/**
 * Fetch interceptor:
 * - Cache-first for same-origin static assets and bundled JS/CSS
 * - Network-with-cache-fallback for navigation requests so PWA launches offline
 * - Cross-origin requests (e.g. Firebase, Firestore, Google APIs) pass through untouched
 */
self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  // Navigation requests (HTML document loads)
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy));
          }
          return networkResponse;
        })
        .catch(async () => {
          const cachedShell = (await caches.match('/index.html')) || (await caches.match('/'));
          if (cachedShell) return cachedShell;
          return new Response(
            '<!doctype html><html><head><meta charset="utf-8"><title>MediMate Offline</title></head><body style="font-family:sans-serif;padding:24px;text-align:center;"><h1>MediMate is offline</h1><p>Please reconnect to load fresh medication data.</p></body></html>',
            { headers: { 'Content-Type': 'text/html' } }
          );
        })
    );
    return;
  }

  // Static assets (bundled JS/CSS, images, icons, manifest)
  const isStaticAsset =
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname === '/manifest.json' ||
    /\.(?:js|css|png|jpg|jpeg|svg|webp|ico|woff2?)$/i.test(url.pathname);

  if (isStaticAsset) {
    event.respondWith(
      caches.match(request).then((cachedResponse) => {
        if (cachedResponse) {
          return cachedResponse;
        }
        return fetch(request).then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return networkResponse;
        });
      })
    );
  }
});

// ── Firebase Configuration ────────────────────────────────────────────────────
const firebaseConfig = {
  apiKey: 'AIzaSyCMcRRpvdvnfNyebPEBjHH6EyKaCK_7boc',
  authDomain: 'medimate-e27da.firebaseapp.com',
  projectId: 'medimate-e27da',
  storageBucket: 'medimate-e27da.firebasestorage.app',
  messagingSenderId: '84707647710',
  appId: '1:84707647710:web:e6e8a1e64ef59b9b87a24f',
};

firebase.initializeApp(firebaseConfig);

const messaging = firebase.messaging();

/**
 * Handle background push messages.
 * Shows a system notification when the app is not in the foreground.
 */
messaging.onBackgroundMessage((payload) => {
  console.log('[firebase-messaging-sw.js] Background message received:', payload);

  const notificationTitle = payload.notification?.title ?? 'MediMate Reminder';
  const notificationOptions = {
    body: payload.notification?.body ?? 'Please check your medications.',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: payload.data?.type ? `medimate-${payload.data.type}-${payload.data.doseId || 'dose'}` : 'medimate-reminder',
    data: payload.data,
    renotify: true,
    silent: false,
    requireInteraction: true,
    vibrate: [300, 100, 300, 100, 300],
  };

  self.registration.showNotification(notificationTitle, notificationOptions);
});

/**
 * Handle notification click — open/focus the app.
 */
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const urlToOpen = new URL('/app/today', self.location.origin).href;

  event.waitUntil(
    clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((windowClients) => {
        for (const client of windowClients) {
          if (client.url === urlToOpen && 'focus' in client) {
            return client.focus();
          }
        }
        if (clients.openWindow) {
          return clients.openWindow(urlToOpen);
        }
      })
  );
});

// ── Background Scheduled Reminders ───────────────────────────────────────────
// Holds active background alarm timers when browser is backgrounded / PWA active.
const activeAlarms = new Map();

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;

  if (data.type === 'SCHEDULE_REMINDERS' && Array.isArray(data.reminders)) {
    // Clear existing alarms
    for (const timerId of activeAlarms.values()) {
      clearTimeout(timerId);
    }
    activeAlarms.clear();

    const now = Date.now();
    for (const rem of data.reminders) {
      const delay = rem.targetTimeMs - now;
      if (delay > 0) {
        const timerId = setTimeout(() => {
          activeAlarms.delete(rem.tag);
          self.registration.showNotification(rem.title, {
            body: rem.body,
            icon: '/icons/icon-192.png',
            badge: '/icons/icon-192.png',
            tag: rem.tag,
            requireInteraction: true,
            vibrate: [200, 100, 200],
            data: { url: '/app/today' },
          });
        }, delay);
        activeAlarms.set(rem.tag, timerId);
      }
    }
  }

  if (data.type === 'CANCEL_REMINDER' && data.tag) {
    if (activeAlarms.has(data.tag)) {
      clearTimeout(activeAlarms.get(data.tag));
      activeAlarms.delete(data.tag);
    }
  }
});

// Service worker mínimo: hace falta para poder instalar la app y recibir lo compartido desde WhatsApp.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => { /* todo va directo al servidor */ });

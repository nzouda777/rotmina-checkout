# rotmina — checkout custom Shopify

Checkout Next.js (App Router) remplaçant le checkout Shopify : paiement Tranzila, création de la commande via l'Admin API, reçus Morning.

- Architecture générale : [`ARCHITECTURE.md`](ARCHITECTURE.md)
- Tracking Meta (Pixel + Conversions API, déduplication, idempotence) : [`docs/META_TRACKING.md`](docs/META_TRACKING.md)
- **Mise en service (clés, étapes manuelles, tests)** : [`docs/SETUP_META_SHOPIFY.md`](docs/SETUP_META_SHOPIFY.md)

## Commandes

```bash
npm run dev     # développement
npm run build   # build de production
npm test        # tests unitaires (vitest)
```

## ⚠️ Canal Facebook & Instagram de Shopify

Le Purchase de ce checkout est envoyé par l'app (Pixel + CAPI, `event_id = purchase_<sessionId>`). Si le canal Facebook & Instagram de Shopify partage aussi les événements serveur des commandes sur le **même dataset**, un Purchase peut être compté deux fois. Vérifier les sources du Purchase dans Events Manager après un paiement test et ajuster le partage de données du canal — procédure détaillée dans [`docs/META_TRACKING.md`](docs/META_TRACKING.md#éviter-un-double-purchase-via-le-canal-facebook--instagram-de-shopify).

# Tracking Meta (Pixel + Conversions API) — checkout custom

Ce document décrit le suivi de **InitiateCheckout** et **Purchase** dans le checkout custom (Next.js, hors domaine Shopify), envoyés **à la fois par le Pixel navigateur et par la Conversions API (CAPI)**, avec déduplication par `event_id`.

---

## 1. Architecture

```
Boutique Shopify (rotmina.co.il)                    Checkout custom (Vercel)
─────────────────────────────────                   ──────────────────────────────────────────────
snippets/rotmina-attribution.liquid
  └ mémorise UTM, fbclid, landing_site, referrer
    (localStorage, 30 j)

bouton "Pay" (shopify-checkout-button.liquid)
  ├ POST /api/checkout/session  ───────────────────▶ session créée (inchangé)
  └ redirection /checkout/<id>?language=…&fbp=…&fbc=…&utm_source=…&landing_site=…&referrer=…
                                                     │
                                                     ▼
                                    app/checkout/layout.tsx → <MetaPixel/>
                                      1. ensureTrackingContext(): lit l'URL, complète fbp/fbc,
                                         écrit les cookies first-party _fbp, _fbc, rotmina_eid,
                                         rotmina_trk (AVANT le chargement du Pixel)
                                      2. charge fbevents.js (next/script afterInteractive),
                                         fbq('init'), 1 PageView par pathname
                                                     │
   (étape « informations » validée)
                     useInitiateCheckoutTracking ────┤ POST /api/meta/initiate-checkout {sessionId, context, customer}
                                                     │   ├ valide (zod), rate-limit
                                                     │   ├ enregistre context + IP + UA → payment_sessions.tracking
                                                     │   ├ ledger: claim "initiate_checkout:<id>" (UUID unique)
                                                     │   ├ CAPI InitiateCheckout (valeurs lues en base ; email, tél.,
                                                     │   │   nom, adresse saisis = user_data hashé, non stockés)
                                                     │   └ renvoie {eventId, customData}
                                                     └ fbq('track','InitiateCheckout', customData, {eventID})

                     POST /api/checkout/charge ──────── enregistre IP + UA du client (pour le Purchase)
                     Tranzila → callback / 3ds-callback / 3ds-complete / bit-callback / charge (carte cadeau)
                                                     ├ (existant) commande Shopify + source_name + note_attributes
                                                     ├ (existant) session → status 'paid'
                                                     └ after(): trackPurchaseForSession(id)
                                                          ├ relit la session, exige status = 'paid'
                                                          ├ ledger: claim "purchase_<id>"  (une seule fois)
                                                          └ CAPI Purchase, user_data hashés

                     /checkout/success ──────────────── usePurchaseTracking:
                                                          GET /api/meta/purchase?sessionId= (répond si 'paid')
                                                          fbq('track','Purchase', customData, {eventID:'purchase_<id>'})
```

### Fichiers

| Fichier | Rôle |
| --- | --- |
| `lib/meta-capi/send.ts` | `sendMetaEvent()` : construction de l'événement, hash, timeout, retry/backoff, logs structurés, `test_event_code`. Ne lève jamais d'exception. |
| `lib/meta-capi/hash.ts` | Normalisation + SHA-256 centralisés (email, téléphone, nom, ville, état, CP, pays, external_id). |
| `lib/meta-capi/ledger.ts` | Idempotence : `sendMetaEventOnce()` (claim → envoi → enregistrement), `MemoryLedger` (tests). |
| `lib/meta-capi/supabase-ledger.ts` | Ledger Supabase (table `meta_capi_events`) + client service-role sans cookies. |
| `lib/meta-capi/events.ts` | Construction InitiateCheckout / Purchase depuis la session, `trackPurchaseForSession()`, `recordClientContext()`. |
| `lib/meta-capi/rate-limit.ts` | Limiteur best-effort des routes publiques de tracking. |
| `lib/tracking/context.ts` | Contexte d'attribution (schéma zod, génération fbp/fbc, `note_attributes`). Isomorphe. |
| `lib/tracking/browser.ts` | Cookies first-party, file d'attente `fbq`, garde anti-doublon par onglet. |
| `components/meta/meta-pixel.tsx` | Pixel navigateur. |
| `components/meta/use-meta-checkout-events.ts` | Hooks InitiateCheckout (après validation de l'étape « informations ») et Purchase (page succès). |
| `app/api/meta/initiate-checkout/route.ts` | Route InitiateCheckout (navigateur → serveur → CAPI). |
| `app/api/meta/purchase/route.ts` | Données du Purchase navigateur (lecture seule, sessions payées uniquement). |
| `scripts/013_meta_tracking.sql` | Colonne `payment_sessions.tracking` + table `meta_capi_events`. |
| `public/shopify-attribution-snippet.liquid` | Capture UTM / landing / referrer sur la boutique. |
| `public/shopify-checkout-button.liquid` | Transmet fbp/fbc/UTM au checkout (modifié). |

### Choix importants

- **`event_id` du Purchase = `purchase_<sessionId>`** (et non l'ID de commande Shopify). L'ID de session est connu du navigateur comme du serveur, il est stable, et il existe même si la création de la commande Shopify échoue après un paiement réussi (le Purchase doit quand même partir). L'ID de session est écrit dans les `note_attributes` de la commande (`checkout_session_id`, `meta_purchase_event_id`), et `custom_data.order_id` = l'ID de session.
- **InitiateCheckout** : envoyé quand le client valide l'étape « informations » (pas à l'ouverture de la page), pour porter email / téléphone / adresse et améliorer l'Event Match Quality. Un visiteur qui part avant de remplir le formulaire n'est pas compté. UUID généré par le serveur une seule fois par session (ligne `initiate_checkout:<id>` du ledger), renvoyé au navigateur pour `eventID`. Refresh / re-render : garde `sessionStorage` + ref côté client, ledger côté serveur.
- **Aucune valeur métier ne vient du navigateur** : montant, devise, produits sont relus dans `payment_sessions`. Les routes n'acceptent que l'ID de session et des identifiants validés par regex (fbp/fbc), des UTM bornés en longueur, un `external_id` UUID.
- **Valeur du Purchase** = total de la commande moins le coupon du checkout (même calcul que le reçu Morning, `paidReceiptAmount`). La carte cadeau utilisée est un moyen de paiement et reste incluse.
- **`content_ids`** = ID de variante Shopify (comme le catalogue du canal Facebook & Instagram).
- **`external_id`** = UUID first-party persistant (`rotmina_eid`, 1 an), hashé avant envoi.
- **IP / user-agent du Purchase** : capturés par `/api/checkout/charge` (requête du navigateur du client), car le Purchase part d'un callback serveur-à-serveur où ces en-têtes ne sont pas ceux du client.
- **Les erreurs CAPI ne bloquent jamais le paiement** : tout l'envoi se fait dans `after()` (après la réponse), `sendMetaEvent` ne lève jamais d'exception, et les sauvegardes du contexte avalent leurs erreurs.
- **Commande Shopify** : la création existante (REST `orders.json`, avec la gestion des remises, du téléphone, etc.) est conservée ; seuls `source_name: "custom-checkout"` et `note_attributes` sont ajoutés. Si Shopify refusait `source_name`, la commande est renvoyée sans ce champ. L'idempotence de la création était déjà assurée (`order_id` vérifié avant création dans chaque callback).

---

## 2. Variables d'environnement

| Variable | Côté | Description |
| --- | --- | --- |
| `NEXT_PUBLIC_META_PIXEL_ID` | public | ID du Pixel / dataset. Absent → Pixel et CAPI désactivés. |
| `META_CAPI_ACCESS_TOKEN` | **serveur uniquement** | Token d'un System User ayant accès au dataset. Jamais préfixé `NEXT_PUBLIC_`. Envoyé dans le corps de la requête (pas dans l'URL), jamais logué. |
| `META_GRAPH_API_VERSION` | serveur | Ex. `v21.0` (défaut). |
| `META_TEST_EVENT_CODE` | serveur | Optionnel. Code « Test events ». **À vider en production.** |
| `SHOPIFY_STORE_DOMAIN` | serveur | Domaine `*.myshopify.com`. |
| `SHOPIFY_ADMIN_API_TOKEN` | serveur | Token Admin API (prioritaire pour la création de commande). |
| `SHOPIFY_ACCESS_TOKEN` | serveur | Ancien nom, encore lu par les autres modules (images produits, remises) : garder les deux renseignés. |
| `SHOPIFY_API_VERSION` | serveur | Ex. `2024-04`. |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | serveur | Déjà utilisés ; le ledger s'en sert aussi. |

---

## 3. Mise en place

1. **Base de données** : exécuter `scripts/013_meta_tracking.sql` dans Supabase (SQL editor).
   Sans cette migration, le tracking fonctionne en mode dégradé : pas de contexte stocké (donc pas de fbp/fbc/IP dans le Purchase, pas d'attributs sur la commande) et pas de ledger (les événements partent avec des `event_id` déterministes et Meta déduplique, mais l'envoi multiple n'est plus empêché côté serveur).
2. **Variables Vercel** : renseigner les variables ci-dessus, redéployer.
3. **Thème Shopify** :
   - créer `snippets/rotmina-attribution.liquid` avec le contenu de `public/shopify-attribution-snippet.liquid` et ajouter `{% render 'rotmina-attribution' %}` avant `</head>` dans `layout/theme.liquid` ;
   - remettre à jour le snippet du bouton de paiement avec la nouvelle version de `public/shopify-checkout-button.liquid`.
4. **System User Meta** : Business Settings → Users → System users → générer un token avec la permission sur le dataset (Pixel) ; Events Manager → dataset → Settings → vérifier que le domaine du checkout est autorisé si vous utilisez la liste de domaines autorisés.
5. **Vérifier les domaines** : le domaine du checkout (Vercel) doit être vérifié dans Business Manager si vous avez activé la configuration des événements agrégés / la vérification de domaine.

### Éviter un double Purchase via le canal Facebook & Instagram de Shopify

Le canal « Facebook & Instagram » de Shopify envoie lui-même des événements (Pixel sur la boutique + CAPI côté Shopify). Les commandes créées par ce checkout passent par l'Admin API avec `source_name = custom-checkout` ; selon le niveau de partage de données du canal, Shopify **peut** aussi émettre un Purchase pour elles, avec un `event_id` différent : il serait compté deux fois.

À faire une fois, après un paiement test :

1. Events Manager → dataset → *Overview* → *Purchase* → ventiler par **source / intégration** : vous devez voir « Browser » et « Server » (cette intégration). Une troisième source « Shopify » (partner integration) sur la même commande signale un doublon.
2. Si c'est le cas, au choix :
   - dans Shopify → *Facebook & Instagram* → *Settings* → *Data sharing*, ramener le partage à un niveau qui n'envoie pas d'événements serveur, ou
   - connecter le canal Shopify à un **dataset différent** de celui utilisé par ce checkout (le canal continue de servir le catalogue et les événements de navigation), ou
   - désactiver le partage de données du canal et laisser ce checkout être la seule source de Purchase.
3. Les événements de navigation de la boutique (PageView, ViewContent, AddToCart) continuent de venir du canal : ce checkout ne les émet pas.

---

## 4. Procédure de test

### 4.1 Tests unitaires

```bash
npm test
```

Couvrent : hash / normalisation, génération et validation fbp/fbc, idempotence (rejeu de webhook, appels concurrents, reprise après échec, claim périmé, ledger indisponible), retry (5xx, timeout, réseau, pas de retry sur 4xx, plafond de tentatives), absence de données personnelles et du token dans les logs.

### 4.2 Test Events (Events Manager)

1. Events Manager → dataset → **Test events** → copier le code, le mettre dans `META_TEST_EVENT_CODE`, redéployer.
2. Pour voir les événements navigateur dans Test Events, ouvrir le checkout depuis le bouton « Open website » de l'écran Test events, ou utiliser l'extension *Meta Pixel Helper*.
3. Ajouter un produit au panier sur la boutique → cliquer sur le bouton de paiement.
   - **InitiateCheckout** apparaît deux fois : *Browser* et *Server*, avec le **même Event ID** (UUID), puis marqué « Deduplicated ».
   - Rafraîchir la page : aucun nouvel InitiateCheckout.
4. Payer (carte test Tranzila / carte cadeau).
   - **Purchase** *Server* avec Event ID `purchase_<sessionId>`, puis *Browser* sur la page succès avec le même ID → « Deduplicated ».
5. Vider `META_TEST_EVENT_CODE` avant la production.

### 4.3 Déduplication

- Dans Test events, chaque paire navigateur/serveur doit afficher le statut de déduplication.
- Dans les logs Vercel, filtrer `"scope":"meta-capi"` : un seul `CAPI event sent` par `event_id`; les rejeux de callback produisent `event already handled, not sent again`.
- En base : `select dedupe_key, status, attempts, fbtrace_id from meta_capi_events where session_id = '<id>';` → une ligne `purchase_<id>` en `sent`.

### 4.4 Qualité de correspondance (Event Match Quality)

Events Manager → dataset → *Overview* → Purchase / InitiateCheckout → **Event match quality** (disponible après ~48 h de trafic réel). Paramètres envoyés :

| Événement | Paramètres |
| --- | --- |
| InitiateCheckout | em, ph, fn, ln, ct, st, zp, country (saisis à l'étape « informations », hashés) + external_id, fbp, fbc, IP, user-agent |
| Purchase | em, ph, fn, ln, ct, st, zp, country, external_id (hashés) + fbp, fbc, IP, user-agent |

Un fbc absent est normal pour le trafic qui ne vient pas d'une publicité Meta.

### 4.5 Paiement de bout en bout

Après un paiement test, vérifier :

1. **Une seule commande Shopify** pour la session, avec *Source* `custom-checkout` et les *Additional details* : `checkout_session_id`, `meta_purchase_event_id`, `utm_*`, `fbp`, `fbc`, `landing_site`, `referrer`.
2. **Un seul Purchase** côté serveur (logs + `meta_capi_events`), même si le callback a été appelé plusieurs fois (rafraîchir la page de retour 3DS, relancer le callback, etc.).
3. Pas de Purchase pour un paiement refusé.

---

## 5. Sécurité et limites connues

- Le token CAPI et le token Shopify ne sont lus que dans du code serveur ; le build client a été vérifié (aucune référence).
- Les routes `/api/meta/*` sont validées par zod, limitées en débit (best-effort, mémoire par instance) et ne peuvent produire qu'un événement par type et par session.
- Aucune donnée personnelle en clair n'est loguée : les logs CAPI contiennent `event_name`, `event_id`, statut HTTP, `fbtrace_id`, nombre de tentatives et message d'erreur Meta.
- **Confirmation de paiement** : le Purchase serveur n'est déclenché que lorsque la session est `paid` en base. Pour les paiements 3DS (`3ds-callback`, `3ds-complete`), le statut est confirmé serveur-à-serveur par Tranzila (`complete3DS`). En revanche, `/api/checkout/callback` et `/api/checkout/bit-callback/success` (logique existante, non modifiée) acceptent `Response=000` sans signature ni re-vérification auprès de Tranzila, et le navigateur les appelle lui-même en secours. Une requête forgée peut donc marquer une session comme payée — et créer une commande Shopify, indépendamment du tracking. Recommandation : vérifier la transaction côté serveur auprès de Tranzila (ou via une notification signée) avant de passer la session en `paid`. Le tracking hérite automatiquement de ce correctif puisqu'il se base sur le statut en base.

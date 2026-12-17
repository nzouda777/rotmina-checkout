# Mise en service du tracking Meta : ce que tu dois faire

Ce guide liste **tout ce qui reste à faire à la main** pour activer le tracking Meta (Pixel + Conversions API) et l'enrichissement des commandes Shopify, dans l'ordre. Pour chaque clé, il indique si elle est **nécessaire** et **comment l'obtenir**.

> Les menus de Meta et de Shopify changent régulièrement. Si un intitulé ne correspond pas exactement, cherche l'écran le plus proche. Les noms des variables et les étapes, eux, ne changent pas.

Le fonctionnement technique est décrit dans [`META_TRACKING.md`](META_TRACKING.md).

---

## 0. Récapitulatif (checklist)

| # | Action | Obligatoire ? | Temps |
|---|---|---|---|
| 1 | Récupérer l'**ID du Pixel** (dataset) Meta | ✅ Oui | 2 min |
| 2 | Générer le **token Conversions API** | ✅ Oui | 5 min |
| 3 | Choisir la **version de l'API Graph** | ➖ Recommandé | 1 min |
| 4 | Récupérer le **code Test Events** | 🧪 Pour les tests seulement | 1 min |
| 5 | Vérifier les **clés Shopify** (déjà en place normalement) | ✅ Oui (déjà fait) | 2 min |
| 6 | Exécuter la **migration SQL** dans Supabase | ✅ Oui | 2 min |
| 7 | Saisir les **variables dans Vercel** et redéployer | ✅ Oui | 5 min |
| 8 | Installer les **snippets dans le thème Shopify** | ✅ Oui | 10 min |
| 9 | Autoriser le **domaine du checkout** côté Meta | ⚠️ Seulement si une liste de domaines autorisés est active | 2 min |
| 10 | **Tester** (Test Events + paiement test) | ✅ Oui | 15 min |
| 11 | Vérifier le **double Purchase** du canal Facebook & Instagram de Shopify | ✅ Oui | 5 min |
| 12 | **Passer en production** (vider le code de test) | ✅ Oui | 2 min |
| 13 | Corriger la vérification des callbacks Tranzila | 🔒 Fortement recommandé (sécurité) | dev |

---

## 1. Tableau des variables d'environnement

| Variable | Nécessaire ? | Secret ? | Si absente |
|---|---|---|---|
| `NEXT_PUBLIC_META_PIXEL_ID` | ✅ Oui | Non (public) | Pixel **et** CAPI désactivés, aucun événement |
| `META_CAPI_ACCESS_TOKEN` | ✅ Oui | 🔒 **Oui, serveur uniquement** | Pas d'événements serveur, seulement le Pixel navigateur |
| `META_GRAPH_API_VERSION` | ➖ Optionnel mais fortement recommandé | Non | `v21.0` par défaut, en fin de vie : **renseigne la dernière version** (étape 3) |
| `META_TEST_EVENT_CODE` | 🧪 Tests seulement | Non | Normal en production |
| `SHOPIFY_STORE_DOMAIN` | ✅ Oui (déjà en place) | Non | Pas de commande Shopify |
| `SHOPIFY_ACCESS_TOKEN` | ✅ Oui (déjà en place) | 🔒 Oui | Pas de commande, d'images produits ni de remises |
| `SHOPIFY_ADMIN_API_TOKEN` | ➖ Optionnel | 🔒 Oui | On utilise `SHOPIFY_ACCESS_TOKEN` à la place |
| `SHOPIFY_API_VERSION` | ✅ Oui (déjà en place) | Non | `2024-04` par défaut (voir étape 5) |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | ✅ Oui (déjà en place) | 🔒 Oui | Le checkout ne fonctionne pas |
| `NEXT_PUBLIC_APP_URL` | ✅ Oui (déjà en place) | Non | Sert à construire `event_source_url` |

> ⚠️ **Ne jamais** ajouter le préfixe `NEXT_PUBLIC_` à `META_CAPI_ACCESS_TOKEN` ni à un token Shopify : ce préfixe rend la variable visible dans le navigateur.

---

## 2. Étape 1 : ID du Pixel (`NEXT_PUBLIC_META_PIXEL_ID`) ✅ obligatoire

**C'est quoi ?** L'identifiant public du Pixel. Meta l'appelle maintenant **dataset** (ensemble de données). C'est un nombre de 15 à 16 chiffres, par exemple `1234567890123456`. Il n'est **pas secret** : il apparaît déjà dans le code source de la boutique.

### Prérequis

- Avoir un **portefeuille business Meta** (ex-Business Manager) qui possède la page Facebook et le compte publicitaire de Rotmina.
- Y être **administrateur**, ou au minimum avoir l'accès **Contrôle total** sur le dataset.

### Quel Pixel utiliser ?

Utilise **le Pixel déjà relié à la boutique** par le canal Facebook & Instagram de Shopify. **N'en crée pas un nouveau.** Sinon, les achats du checkout seraient comptés sur un Pixel différent de celui des campagnes, des audiences et des événements du site Shopify (ViewContent, AddToCart). Le risque de doublon est traité à l'étape 11.

### Méthode A : depuis Shopify (pour savoir quel Pixel est le bon)

1. Admin Shopify → **Canaux de vente** → **Facebook & Instagram** → **Paramètres** (*Settings*).
2. Section **Partage de données** (*Data sharing*) : le Pixel connecté y est affiché avec son nom et son **ID**.
3. Note cet ID, puis vérifie-le dans Meta avec la méthode B.

### Méthode B : depuis Meta Events Manager

1. Ouvre <https://business.facebook.com/events_manager2>.
2. En haut à gauche, sélectionne le **bon portefeuille business** (celui de Rotmina).
3. Colonne de gauche → icône **Sources de données** (*Data sources*).
4. Clique sur le dataset de la boutique. Il porte souvent le nom de la boutique, ou « Shopify ».
5. L'**ID** est affiché sous le nom du dataset, dans le panneau de droite, et aussi dans l'onglet **Paramètres** (*Settings*).
6. Copie-le. C'est la valeur de `NEXT_PUBLIC_META_PIXEL_ID`.

> **Si aucun dataset n'existe :** dans Events Manager, clique sur **Connecter des données** (*Connect data*) → **Web** → donne-lui un nom (ex. « Rotmina ») → **Créer**. Récupère ensuite l'ID comme ci-dessus. Pense aussi à le connecter au canal Facebook & Instagram de Shopify.

```env
NEXT_PUBLIC_META_PIXEL_ID=1234567890123456
```

---

## 3. Étape 2 : token Conversions API (`META_CAPI_ACCESS_TOKEN`) ✅ obligatoire

**C'est quoi ?** Le jeton qui autorise **le serveur** à envoyer des événements à ce dataset. 🔒 **Il est secret.** Il ne doit jamais apparaître dans le navigateur, dans Git, ni dans un message ou une capture d'écran.

### Prérequis

- Être **administrateur du portefeuille business** propriétaire du dataset. Sans ce droit, le bouton de génération n'apparaît pas.
- Si le dataset a été créé par Shopify **dans un autre portefeuille business**, génère le token depuis ce portefeuille-là. Le token doit appartenir au même business que le dataset.

### Méthode A (recommandée) : génération directe dans Events Manager

1. <https://business.facebook.com/events_manager2> → bon portefeuille → **Sources de données** → ton dataset (le même qu'à l'étape 1).
2. Onglet **Paramètres** (*Settings*).
3. Descends jusqu'à la section **API Conversions** (*Conversions API*).
4. Dans le bloc **Configurer l'intégration directe** (*Set up direct integration*), clique sur **Générer un token d'accès** (*Generate access token*).
   - Si Meta propose un parcours guidé (« Configurer avec une intégration de partenaire » ou « Gateway »), **ne le suis pas** : on utilise l'intégration **directe**. Le code est déjà écrit.
5. Le token s'affiche **une seule fois**. Copie-le immédiatement dans un gestionnaire de mots de passe.
6. Il commence en général par `EAA…` et fait environ 200 caractères.

Meta crée automatiquement, en arrière-plan, un **utilisateur système** nommé d'après le dataset et lui attache ce token. Un token généré ainsi **n'expire pas**.

### Méthode B : utilisateur système créé à la main

À utiliser si le bouton de la méthode A est absent ou grisé, ou si tu veux contrôler précisément les droits.

1. **Créer une app Meta (une seule fois).** Ouvre <https://developers.facebook.com/apps> → **Créer une app** → type **Business** (ou « Autre » → « Business ») → relie-la au portefeuille business de Rotmina. L'app sert uniquement de support au token : rien à publier, rien à faire valider.
2. **Créer l'utilisateur système.** Ouvre <https://business.facebook.com/settings> → **Utilisateurs** → **Utilisateurs système** → **Ajouter**. Nom : `rotmina-capi`. Rôle : **Admin**.
3. **Donner l'accès au dataset.** Sur cet utilisateur → **Attribuer des éléments** (*Assign assets*) → **Ensembles de données / Pixels** → coche ton dataset → active **Contrôle total** (*Full control*, ou au minimum « Gérer le Pixel ») → **Enregistrer**.
4. **Ajouter l'app.** Dans **Paramètres business** → **Comptes** → **Apps**, vérifie que l'app de l'étape 1 est bien présente. Sinon, ajoute-la.
5. **Générer le token.** Sur l'utilisateur système → **Générer un nouveau token** :
   - App : celle de l'étape 1 ;
   - Expiration : **Jamais** (*Never*) ;
   - Permissions : `ads_management` et `business_management` ;
   - **Générer**, puis copie le token immédiatement.

### Vérifier que le token fonctionne (2 minutes)

Commence par récupérer un code de test (voir l'étape 4). Ensuite, dans un terminal, remplace les trois valeurs entre `<…>` par les tiennes :

```bash
curl -X POST "https://graph.facebook.com/v24.0/<PIXEL_ID>/events" \
  -H "Content-Type: application/json" \
  -d '{
    "access_token": "<TOKEN>",
    "test_event_code": "<TEST_CODE>",
    "data": [{
      "event_name": "PageView",
      "event_time": '"$(date +%s)"',
      "action_source": "website",
      "event_source_url": "https://exemple.com",
      "user_data": { "client_user_agent": "curl-test", "client_ip_address": "203.0.113.10" }
    }]
  }'
```

- **Réponse `{"events_received":1,...}`** : le token et l'ID sont bons. L'événement apparaît dans l'onglet **Tester les événements**.
- **Erreur `190` (Invalid OAuth access token)** : le token est mal copié, révoqué, ou provient d'un autre business.
- **Erreur `100` ou « Unsupported post request »** : l'ID du Pixel est faux, ou l'utilisateur système n'a pas accès à ce dataset (revois le point 3 de la méthode B).
- **Erreur `2500` ou « Unknown path components »** : la version de l'API est mal écrite (il faut le format `v24.0`).

> Ne colle jamais ce token dans un outil en ligne ni dans une conversation. Pour ce test, utilise ton propre terminal.

### Où le mettre

```env
META_CAPI_ACCESS_TOKEN=EAAxxxxxxxxxxxxxxxxxxxxxxxx
```

- **Vercel :** à saisir dans Settings → Environment Variables (voir l'étape 7). Coche **Sensitive**.
- **En local :** à mettre dans `.env`, qui n'est pas versionné. **Jamais** dans `.env.example`.
- ⚠️ **Jamais** de préfixe `NEXT_PUBLIC_` : ce préfixe enverrait le token au navigateur.

### Si le token fuite ou doit être changé

1. <https://business.facebook.com/settings> → **Utilisateurs système** → l'utilisateur concerné → **Révoquer les tokens**.
2. Génère un nouveau token (méthode A ou B).
3. Mets à jour la variable dans Vercel, puis **redéploie**.

---

## 4. Étape 3 : version de l'API Graph (`META_GRAPH_API_VERSION`) ➖ optionnel mais fortement recommandé

**C'est quoi ?** La version de l'API Meta utilisée dans l'URL `https://graph.facebook.com/<version>/<pixel id>/events`. Ce n'est **pas une clé** : rien à générer, rien de secret.

**Pourquoi la changer ?** Le code utilise `v21.0` par défaut. Meta retire chaque version environ **2 ans** après sa sortie, et `v21.0` date d'octobre 2024 : elle est **en fin de vie, voire déjà retirée**. Une version retirée provoque un refus des appels, et donc plus aucun événement serveur.

**Comment choisir la bonne valeur :**

1. Ouvre <https://developers.facebook.com/docs/graph-api/changelog>.
2. Repère, en haut du tableau, la **dernière version publiée** (colonne *Version*, par exemple `v24.0`). Tu peux aussi consulter <https://developers.facebook.com/docs/graph-api/changelog/versions>, qui indique la date de retrait de chaque version (*Available until*).
3. Mets cette valeur, au format `vXX.0` :

```env
META_GRAPH_API_VERSION=v24.0
```

4. Vérifie-la avec la commande `curl` de l'étape 2, en mettant la même version dans l'URL.
5. **Une fois par an**, regarde la date de retrait et remonte la version si besoin. Le format des événements Conversions API ne change quasiment jamais d'une version à l'autre.

---

## 5. Étape 4 : code Test Events (`META_TEST_EVENT_CODE`) 🧪 tests seulement

1. Events Manager → ton dataset → onglet **Tester les événements** (*Test events*).
2. Dans la partie **Événements serveur** / *Confirm your server's events are set up correctly*, copie le code (format `TEST12345`).
3. Mets-le dans `META_TEST_EVENT_CODE` **uniquement pendant la phase de test**.

> ⚠️ Tant que cette variable est remplie, les événements serveur sont traités comme des **tests** et **ne comptent pas** dans les campagnes. Il faut la **vider** pour la production (étape 12).

---

## 6. Étape 5 : clés Shopify ✅ déjà en place

Le checkout crée déjà des commandes : `SHOPIFY_STORE_DOMAIN` et `SHOPIFY_ACCESS_TOKEN` sont donc normalement configurées. **Tu n'as rien à créer**, seulement à vérifier :

### `SHOPIFY_STORE_DOMAIN`
- Doit être le domaine **`xxxx.myshopify.com`** (pas le domaine public), sinon la création de commande échoue.
- Où le trouver : admin Shopify → **Paramètres** → **Domaines**, ou dans l'URL de l'admin.

### `SHOPIFY_ACCESS_TOKEN` / `SHOPIFY_ADMIN_API_TOKEN`
- `SHOPIFY_ACCESS_TOKEN` (token `shpat_…`) est **déjà utilisé** par la création de commande, les images produits et les remises. **Garde-le.**
- `SHOPIFY_ADMIN_API_TOKEN` est **optionnel**. S'il est rempli, il remplace l'autre **uniquement pour la création de commande**. Le plus simple est de ne pas le remplir, ou d'y mettre exactement le même token.
- Scopes (droits) nécessaires sur l'app qui a fourni le token :
  - `write_orders` (et `read_orders`) : création des commandes
  - `read_products` : images et liste des produits
  - `read_discounts` : synchronisation des codes promo
- Pour vérifier : admin Shopify → **Paramètres** → **Applications et canaux de vente** → **Développer des applications** → ton app → **Configuration** / **Identifiants API**.

### Créer un nouveau token (seulement en cas de perte)
- Admin Shopify → **Paramètres** → **Applications et canaux de vente** → **Développer des applications** → **Créer une application** → configure les scopes ci-dessus → **Installer** → l'onglet **Identifiants API** affiche le token Admin API **une seule fois**.
- Shopify fait migrer la création d'apps personnalisées vers le **Dev Dashboard** (<https://dev.shopify.com>). Si le bouton « Développer des applications » n'est plus proposé, crée l'app dans le Dev Dashboard, installe-la sur la boutique et suis la procédure d'obtention du token indiquée là-bas. **Ne supprime pas l'app actuelle** tant que le nouveau token n'est pas en place et testé.

### `SHOPIFY_API_VERSION`
- Valeur actuelle : `2024-04`. Shopify ne supporte chaque version qu'environ **12 mois**. Quand une version n'est plus supportée, Shopify répond avec la plus ancienne version encore supportée, ce qui peut changer le comportement sans prévenir.
- **Recommandé (indépendant du tracking)** : passer à une version supportée (liste sur <https://shopify.dev/docs/api/usage/versioning>), puis faire une commande test pour tout vérifier.

---

## 7. Étape 6 : migration de la base Supabase ✅ obligatoire

Elle crée la colonne `payment_sessions.tracking` et la table `meta_capi_events`. Sans elle, le tracking marche en **mode dégradé** : pas d'UTM ni de fbp/fbc sur les commandes, une moins bonne correspondance des événements, et pas de protection serveur contre les envois en double.

1. <https://supabase.com/dashboard> → ton projet → **SQL Editor** → **New query**.
2. Copie-colle le contenu de `scripts/013_meta_tracking.sql`, puis clique sur **Run**.
3. Vérifie avec :
   ```sql
   select column_name from information_schema.columns
   where table_name = 'payment_sessions' and column_name = 'tracking';
   select count(*) from meta_capi_events;
   ```
   La première requête doit renvoyer une ligne, la seconde `0`.

Le script peut être relancé sans risque (`IF NOT EXISTS`).

---

## 8. Étape 7 : variables dans Vercel ✅ obligatoire

1. <https://vercel.com> → projet du checkout → **Settings** → **Environment Variables**.
2. Ajoute les variables suivantes pour l'environnement **Production**, et **Preview** si tu testes sur une preview :

   | Nom | Valeur |
   |---|---|
   | `NEXT_PUBLIC_META_PIXEL_ID` | ID de l'étape 1 |
   | `META_CAPI_ACCESS_TOKEN` | token de l'étape 2 (cocher **Sensitive** si proposé) |
   | `META_GRAPH_API_VERSION` | ex. `v24.0` (étape 3) |
   | `META_TEST_EVENT_CODE` | code de l'étape 4, **pendant les tests seulement** |

3. **Redéploie** : onglet **Deployments** → dernier déploiement → **⋯** → **Redeploy**. Les variables `NEXT_PUBLIC_*` sont intégrées au moment du build, donc un redéploiement est obligatoire.
4. En local (facultatif) : ajoute les mêmes lignes dans `.env`. Ce fichier n'est pas versionné.

---

## 9. Étape 8 : thème Shopify ✅ obligatoire

Sans cette étape, le checkout ne reçoit ni les UTM ni l'identifiant Meta du visiteur. Les événements partent quand même, mais ils sont moins bien attribués aux publicités.

> Conseil : **duplique le thème** avant de le modifier (Boutique en ligne → Thèmes → **⋯** → **Dupliquer**).

### 8.1 Snippet de capture d'attribution (nouveau)
1. Admin Shopify → **Boutique en ligne** → **Thèmes** → thème actif → **⋯** → **Modifier le code**.
2. Dossier **Snippets** → **Ajouter un snippet** → nom : `rotmina-attribution`.
3. Colle le contenu de `public/shopify-attribution-snippet.liquid` → **Enregistrer**.
4. Ouvre **Layout → `theme.liquid`** et ajoute juste avant `</head>` :
   ```liquid
   {% render 'rotmina-attribution' %}
   ```
5. **Enregistrer**.

### 8.2 Bouton de paiement (mise à jour)
1. Retrouve l'endroit où le code de `public/shopify-checkout-button.liquid` a été collé : cherche `rotmina-checkout-cta` avec la recherche de l'éditeur de code (souvent un snippet ou une section du panier).
2. Remplace **tout** son contenu par la nouvelle version de `public/shopify-checkout-button.liquid` → **Enregistrer**.

### 8.3 Vérification rapide
1. Ouvre la boutique avec `?utm_source=test&fbclid=abc123` à la fin de l'URL.
2. Ajoute un produit au panier et clique sur le bouton de paiement.
3. L'URL du checkout doit contenir `fbclid=abc123`, `utm_source=test`, `landing_site=…`, et `fbp=…` si le Pixel de la boutique est actif.

---

## 10. Étape 9 : domaine du checkout côté Meta ⚠️ conditionnel

- **Liste de domaines autorisés** : Events Manager → dataset → **Paramètres** → **Autorisations de trafic** (*Traffic permissions*). Si une **liste d'autorisation** (*allow list*) est active, ajoute le domaine du checkout (ex. `rotmina-checkout.vercel.app`), sinon les événements du Pixel navigateur venant de ce domaine seront bloqués. Si aucune liste n'est active, il n'y a rien à faire.
- **Vérification de domaine** (Paramètres business → **Sécurité de la marque** → **Domaines**) : elle n'est **pas nécessaire** pour recevoir les événements. Note qu'un sous-domaine `*.vercel.app` **ne peut pas** être vérifié, car tu ne possèdes pas `vercel.app`.
- **Optionnel, amélioration** : servir le checkout sur un sous-domaine de la boutique (ex. `pay.rotmina.co.il`, via Vercel → Settings → Domains). Cela permet de vérifier le domaine. Il faudra alors mettre à jour `NEXT_PUBLIC_APP_URL`, les réglages `EXTERNAL_PAYMENT_API_URL` / `EXTERNAL_PAYMENT_FRONTEND_URL` du thème, et la liste `ALLOWED_ORIGINS` de `app/api/checkout/session/route.ts`.

---

## 11. Étape 10 : tests ✅ obligatoire

`META_TEST_EVENT_CODE` doit être rempli et l'app redéployée.

1. **Tests unitaires** (en local) : `npm test`. Les 54 tests doivent passer.
2. Events Manager → dataset → **Tester les événements**. Pour voir aussi les événements **navigateur**, saisis l'URL de la boutique dans le champ prévu et ouvre-la depuis cet écran. L'extension Chrome **Meta Pixel Helper** permet aussi de les voir.
3. Sur la boutique, ajoute un produit au panier, clique sur le bouton de paiement, puis remplis et valide l'étape « informations » (email, téléphone, adresse) :
   - **InitiateCheckout** n'est envoyé qu'à ce moment-là (pas à l'ouverture de la page). Il doit apparaître en **Navigateur** et en **Serveur**, avec le **même Event ID**, puis être indiqué comme dédupliqué.
   - Dans le détail de l'événement **Serveur**, les paramètres client doivent inclure email, téléphone, prénom, nom, ville, code postal, pays, et `fbc` si l'URL contenait `fbclid`.
   - Revenir aux informations et les revalider, ou rafraîchir la page, ne doit **pas** créer de nouvel InitiateCheckout.
4. Fais un paiement test :
   - **Purchase** doit arriver en **Serveur**, puis en **Navigateur** sur la page de succès, avec le même Event ID `purchase_<id de session>`.
5. Dans l'admin Shopify, ouvre la commande. Elle doit être **unique**, avec la source `custom-checkout` et, dans *Détails supplémentaires*, `checkout_session_id`, `meta_purchase_event_id`, `utm_*`, `fbp`, `fbc`, `landing_site`.
6. Dans Supabase :
   ```sql
   select dedupe_key, status, attempts, fbtrace_id, last_error
   from meta_capi_events order by created_at desc limit 10;
   ```
   Tu dois voir une ligne `purchase_<id>` au statut `sent`.
7. Dans les logs Vercel (**Logs**, filtre `meta-capi`), tu dois voir `CAPI event sent`. Pas de `CAPI event failed`.

Procédure détaillée : [`META_TRACKING.md` §4](META_TRACKING.md#4-procédure-de-test).

---

## 12. Étape 11 : double Purchase du canal Facebook & Instagram ✅ obligatoire

Le canal Shopify « Facebook & Instagram » peut lui aussi envoyer un Purchase pour les commandes créées par ce checkout. Ce Purchase porte un autre Event ID, il serait donc **compté deux fois**.

1. Après le paiement test (et à nouveau après 24 à 48 h de trafic réel) : Events Manager → dataset → **Vue d'ensemble** → **Purchase** → regarde la répartition par **source / intégration**.
2. **Normal** : « Navigateur » et « Serveur » (ce checkout), dédupliqués.
3. **Problème** : une source supplémentaire « Shopify » (intégration partenaire) sur les mêmes commandes. Dans ce cas, choisis **une** des solutions :
   - Shopify → **Facebook & Instagram** → **Paramètres** → **Partage des données** : baisse le niveau pour que Shopify n'envoie plus d'événements serveur ;
   - ou relie le canal Shopify à un **autre dataset** que celui utilisé par le checkout ;
   - ou désactive le partage de données du canal.

---

## 13. Étape 12 : passage en production ✅ obligatoire

1. Vercel → **supprime ou vide `META_TEST_EVENT_CODE`** → **Redeploy**.
2. Fais un dernier paiement réel (petit montant, puis rembourse-le si besoin) et vérifie dans Events Manager → **Vue d'ensemble** que le Purchase apparaît (délai de quelques minutes à 1 h).
3. Après environ 48 h, regarde la **Qualité de correspondance des événements** (*Event Match Quality*) de Purchase et InitiateCheckout. Pour Purchase, une note de « Bonne » ou plus est attendue.

---

## 14. Étape 13 : sécurité des callbacks Tranzila 🔒 fortement recommandé

Ce problème existait **avant** le tracking. `/api/checkout/callback` et `/api/checkout/bit-callback/success` acceptent `Response=000` sans vérification auprès de Tranzila. Une requête forgée peut marquer une session comme payée, ce qui crée une commande Shopify et un Purchase.

**À faire (développement)** : avant de passer la session en `paid`, vérifier la transaction côté serveur auprès de Tranzila, avec leur API de consultation de transaction ou une notification signée. Demande au support Tranzila quelle méthode est disponible sur ton terminal. Le tracking se basant sur le statut en base, il sera automatiquement protégé par ce correctif.

---

## 15. Dépannage

| Symptôme | Cause probable | Solution |
|---|---|---|
| Aucun événement (ni navigateur ni serveur) | `NEXT_PUBLIC_META_PIXEL_ID` absent, ou pas de redéploiement | Vérifier la variable, puis **Redeploy** |
| Navigateur OK, serveur absent | `META_CAPI_ACCESS_TOKEN` absent | Logs Vercel : `CAPI not configured` |
| Logs : `OAuthException … Invalid OAuth access token` | Token invalide ou révoqué | Régénérer le token (étape 2) |
| Logs : `… does not have permission` / dataset introuvable | Le token n'a pas accès à ce dataset | Attribuer le dataset à l'utilisateur système (Contrôle total) |
| Logs : `Unsupported get request` / version | Version Graph retirée | Mettre à jour `META_GRAPH_API_VERSION` |
| Événements visibles seulement dans « Tester les événements » | `META_TEST_EVENT_CODE` encore rempli | Le vider et redéployer |
| Événements navigateur bloqués | Liste de domaines autorisés active | Ajouter le domaine du checkout (étape 9) |
| Pas d'UTM ni de fbp sur la commande Shopify | Migration non faite, ou snippets non installés | Étapes 6 et 8 |
| Logs : `tracking context not saved (is migration 013 applied?)` | Migration non exécutée | Étape 6 |
| Purchase compté deux fois | Canal Facebook & Instagram de Shopify | Étape 11 |
| Commande Shopify absente après paiement | Indépendant du tracking : token, scopes ou domaine Shopify | Étape 5, logs `[SHOPIFY]` |

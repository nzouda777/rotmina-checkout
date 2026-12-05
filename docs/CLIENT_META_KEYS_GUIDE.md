# Meta tracking setup: what we need from you

To track purchases from the new checkout in your Meta (Facebook / Instagram) ads, we need **2 items** from your Meta account, plus **1 optional item**. It takes about **10 minutes**.

| # | Item | What it looks like | Secret? |
|---|---|---|---|
| 1 | **Pixel (dataset) ID** | A 15–16 digit number, e.g. `1234567890123456` | No |
| 2 | **Conversions API access token** | A long code (~200 characters) starting with `EAA…` | 🔒 **Yes** |
| 3 | *(optional)* **Test event code** | e.g. `TEST12345` | No |

> **Before you start:** you need to be an **admin** of the Meta business portfolio (formerly "Business Manager") that owns the Rotmina Facebook page and ad account. If you are not an admin, ask the person who is to follow this guide.
>
> Meta changes its menus from time to time. If a label doesn't match exactly, look for the closest one.

---

## Step 1: Find which Pixel your Shopify store uses

We must use **the Pixel already connected to your Shopify store**. Please **do not create a new one**: your campaigns, audiences and past data are all attached to the existing one.

1. In your **Shopify admin**, go to **Sales channels** → **Facebook & Instagram** → **Settings**.
2. Open **Data sharing**.
3. Note the **name** and **ID** of the connected Pixel (dataset).

If you can't find it there, Step 2 shows where to find it in Meta.

---

## Step 2: Copy the Pixel (dataset) ID

1. Go to **Meta Events Manager**: <https://business.facebook.com/events_manager2>
2. At the top left, make sure the **Rotmina business portfolio** is selected.
3. In the left sidebar, click **Data sources**.
4. Click the dataset that matches Step 1. It is usually named after the store, or "Shopify".
5. The **ID** is shown under the dataset name. You can also find it in the **Settings** tab.
6. **Copy this number.** This is item **#1**.

---

## Step 3: Generate the Conversions API access token

1. Still on the same dataset in Events Manager, open the **Settings** tab.
2. Scroll down to the **Conversions API** section.
3. Under **Set up direct integration**, click **Generate access token**.
   - If Meta suggests a partner integration or a "Gateway" setup, **skip it**. We only need the token.
4. The token is displayed **only once**. **Copy it right away** and save it somewhere safe, such as your password manager.
5. This is item **#2**.

**If the "Generate access token" button is missing or greyed out,** you are probably not an admin of the business portfolio that owns this dataset. Ask the admin to do this step, or let me know and I'll send you the alternative method.

---

## Step 4 (optional): Copy the test event code

This lets us test the setup without affecting your real ad statistics.

1. On the same dataset, open the **Test events** tab.
2. In the server events section, copy the code shown, for example `TEST12345`.
3. This is item **#3**.

---

## Step 5: Send the items securely

| Item | How to send it |
|---|---|
| #1 Pixel ID | Any way you like: email, WhatsApp… |
| #3 Test event code | Any way you like |
| #2 **Access token** 🔒 | **Securely, please:** see below |

The access token gives access to your Meta data, so please treat it like a password:

- ✅ **Best option:** share it through a password manager (1Password, Bitwarden…), or through a one-time secret link such as <https://onetimesecret.com>. The link self-destructs once I open it.
- ✅ **Acceptable:** send it in a different channel from the Pixel ID. For example, send the Pixel ID by email and the token by WhatsApp.
- ❌ **Please don't** post it in a group chat, a shared document or a screenshot.

---

## Good to know

- **The token does not expire.** You won't need to repeat this unless it's revoked.
- **You stay in control.** You can revoke the token at any time in <https://business.facebook.com/settings> → **Users** → **System users** → select the system user → **Revoke tokens**. Tracking stops until a new token is generated.
- **Nothing changes in your ads or in Shopify.** We only add purchase events from the new checkout to your existing Pixel. This improves the reporting and optimisation of your campaigns.

If anything is unclear, send me a screenshot of the screen you're on (**never of the token itself**) and I'll guide you.

Thank you!

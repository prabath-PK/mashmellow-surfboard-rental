# Sending invoices on WhatsApp: setup guide

This guide connects the app to the **WhatsApp Business Cloud API**, Meta's official API. Once it's set up, staff open a finalized invoice and click **Send via WhatsApp**. The guest gets the invoice PDF as a document from the shop's own business number. Nobody has to log in to WhatsApp Web or scan a QR code.

Until these steps are done, the app shows WhatsApp as **not set up** and sends nothing. Every other feature works without it.

## What you need

- A **Meta Business** account (business.facebook.com) for the shop.
- A **phone number for the business**. It must be able to receive an SMS or a call for verification, and it must not be signed in to the WhatsApp or WhatsApp Business phone app. A number already in the app has to be removed from it first.
- The app running on a **public HTTPS address**, for example a VPS, Render, Railway or Fly.io; see the README's Deployment section. You can send without one, but delivery and read updates only work from a public address.

## 1. Create the Meta app and WhatsApp account

1. Go to developers.facebook.com, choose **My Apps → Create App**, choose the **Business** type, and link it to the shop's Meta Business account.
2. In the app, add the **WhatsApp** product. Meta creates a **WhatsApp Business Account (WABA)** with a free test number.
3. Under **WhatsApp → API Setup**, add your real business number and verify it with the code Meta sends. Set the display name the guest will see; Meta reviews it.
4. On the same page, note two IDs:
   - **Phone number ID**: a long number. It is *not* the phone number itself. It goes in `META_WHATSAPP_PHONE_NUMBER_ID`.
   - **WhatsApp Business Account ID**: it goes in `META_WHATSAPP_BUSINESS_ACCOUNT_ID`.
5. Under **Business settings → Payment methods** for the WhatsApp account, add a payment method. Utility template messages are charged by Meta.

## 2. Create a permanent access token

The temporary token on the API Setup page expires after 24 hours. Use a system user token instead.

1. **Business settings → Users → System users → Add**, with the Admin role.
2. **Assign assets**: add the Meta app and the WhatsApp account, with full control.
3. **Generate token**:
   - Choose the app.
   - Set the expiry to **Never**.
   - Tick the permissions `whatsapp_business_messaging` and `whatsapp_business_management`.
4. Copy the token once, straight into the server settings (step 5) as `META_WHATSAPP_ACCESS_TOKEN`. Don't paste it into chat, email or code.

## 3. Create the invoice template

Messages the business sends first must use a template that Meta has approved. In **WhatsApp Manager → Message templates → Create template**:

| Field | Value |
|---|---|
| Category | **Utility** |
| Name | e.g. `rental_invoice_pdf`: lowercase letters, numbers and underscores. Goes in `WHATSAPP_INVOICE_TEMPLATE_NAME` |
| Language | e.g. English (`en`). Goes in `WHATSAPP_TEMPLATE_LANGUAGE`; it must match the template's language code exactly (`en` and `en_US` are different) |
| Header | **Document** (upload any sample PDF for the review) |
| Body | Exactly three numbered fields, in this order: guest name, invoice number, amount |
| Footer (recommended) | `Reply STOP to stop WhatsApp messages` |

Example body:

```
Hi {{1}}, thank you for renting with us. Your invoice {{2}} for {{3}} is attached as a PDF.
```

Sample values for the review: `Ana Perera`, `INV-26L001`, `USD 45.00`.

Submit it and wait for **Approved**. Approval usually takes minutes, sometimes up to a day. The app checks the template before each send and refuses to send if any of these are true:
- it isn't approved;
- it isn't a Utility template;
- it has no Document header;
- its body doesn't have exactly the three numbered fields.

## 4. Choose a webhook verify token

Make up a long random string, for example from a password manager. It goes in `META_WHATSAPP_WEBHOOK_VERIFY_TOKEN`; you'll also enter it in Meta in step 6.

Also copy the **App secret** from **App settings → Basic** into `META_WHATSAPP_APP_SECRET`. The app uses it to check that every webhook really comes from Meta. Webhooks are refused while it isn't set.

## 5. Put the settings on the server

Set these as environment variables on your host's secret or environment settings page, or in the `.env` file next to the app when running it yourself. `.env.example` lists them all with placeholders only.

```
META_WHATSAPP_ACCESS_TOKEN=<system user token>
META_WHATSAPP_PHONE_NUMBER_ID=<phone number ID>
META_WHATSAPP_BUSINESS_ACCOUNT_ID=<WABA ID>
META_WHATSAPP_APP_SECRET=<app secret>
META_WHATSAPP_WEBHOOK_VERIFY_TOKEN=<your random string>
META_WHATSAPP_API_VERSION=v26.0
WHATSAPP_INVOICE_TEMPLATE_NAME=rental_invoice_pdf
WHATSAPP_TEMPLATE_LANGUAGE=en
```

Then restart the app. The values stay on the server: the browser never receives them, and the settings screen only shows whether each one is set or missing. Never commit `.env`, which `.gitignore` already excludes.

`META_WHATSAPP_API_VERSION` defaults to `v26.0`. Meta retires old versions about two years after release, so update it now and then, using Meta's Graph API changelog.

## 6. Connect the webhook (delivery updates)

1. In the Meta app go to **WhatsApp → Configuration → Webhook → Edit**:
   - **Callback URL**: `https://<your-domain>/api/whatsapp/webhook`. The exact address is shown under **Owner Admin → Business Profile → WhatsApp Cloud API**, with a copy button.
   - **Verify token**: the string from step 4.
2. Click **Verify and save**. Meta calls the app, and the settings screen then shows **Verified**.
3. Under **Webhook fields**, subscribe to **messages**. This carries both delivery statuses and guest replies, so the app can handle STOP.

## 7. Test without messaging anyone

1. Sign in as the owner and open **Owner Admin → Business Profile → WhatsApp Cloud API**.
2. Click **Test connection**. This only *reads* from Meta, never sends a message:
   - it shows the business number and its display name;
   - it checks the invoice template and lists any problems.
3. When everything is green, send a first real invoice to **your own WhatsApp number**:
   1. Create a test rental for yourself and finalize the invoice.
   2. Click **Send via WhatsApp** and check the details and the PDF preview.
   3. Confirm.
   4. Watch the status in the invoice's message history go from *Accepted* to *Sent*, *Delivered* and *Read*.

## How sending works

- **Who can send**:
  - the owner always can;
  - other roles need **Send Invoices via WhatsApp** under Role Permissions. Manager has it by default; Counter Staff don't.
  - Staff with billing access can see the history.
- **Before sending**, staff see the guest's name, their checked international number, the invoice number, the amount and a preview of the exact PDF. Then they confirm.
- **The PDF itself is sent.** The server uploads it to Meta and sends the template with that media as the document. The guest never gets a link, and no permanent public invoice URL is created.
- **Consent**:
  - The guest check-in and POS forms have an optional "invoice on WhatsApp" tick box.
  - If consent isn't recorded, staff confirm it in the send dialog, recorded under their name.
  - If a guest replies **STOP**, they are opted out automatically; **START** opts them back in.
  - Staff can record an opt-out by hand. After an opt-out, only the owner can send again, after the guest asks, and that is recorded too.
- **No double sends**:
  - Each dialog has its own request key, so a double click sends once.
  - A second send of the same invoice needs an extra confirmation.
  - Two staff members can't send the same invoice at the same moment.
- **Timeouts**: if WhatsApp doesn't answer within 15 seconds, the message is marked **Unconfirmed** and *not* resent. It may still arrive; the status updates if Meta confirms it later.
- **Missing delivery updates**: nothing is ever resent automatically because a delivery update hasn't arrived.
- **Rate limits**: 10 sends per staff member per 10 minutes, and 5 per invoice per hour.
- **Records**: every attempt is saved with the rental, invoice, number, Meta message ID, PDF fingerprint (SHA-256), template, status, times, error and sender. Webhook events are stored once each, so Meta's retries change nothing.

## Retention

- A private copy of each sent PDF is kept on the server, in `DATA_DIR/private/whatsapp/`, for **30 days**. Staff can open it from the history; it is never public. After that it's deleted, but its fingerprint stays in the record.
- The PDF uploaded to Meta is deleted from Meta after **7 days**, or straight away if the send failed. Meta removes it after 30 days in any case.
- The guest pass download link stops serving the PDF **30 days after the invoice is finalized**.
- The clean-up runs a minute after the server starts and every 6 hours after that.

## Common problems

| Message in the app | What to do |
|---|---|
| Not set up yet | One of the variables in step 5 is missing; the settings screen shows which. Restart after changing them. |
| Access token has expired or is invalid | Create a new system user token (step 2) with expiry *Never*. |
| Template ... was not found | Check the name and language code match exactly, including `en` vs `en_US`. |
| Template is pending / rejected | Wait for approval, or fix and resubmit it in WhatsApp Manager. |
| Template needs a Document header / needs exactly 3 fields | Edit the template as in step 3. |
| More than 24 hours have passed ... only an approved template | You are not using a template; check the template settings. |
| The message could not be delivered | The number may not be on WhatsApp, or the guest's app needs updating. |
| Webhook "not yet" verified | The callback URL must be public HTTPS and the verify token must match exactly. |
| Webhook requests rejected | `META_WHATSAPP_APP_SECRET` doesn't match the Meta app's secret. |

## Reusing it in other apps

[backend/src/whatsapp/cloud/](../backend/src/whatsapp/cloud/) is self-contained: it has no database or app imports. It provides:
- the Cloud API client: media upload, template send, phone and template lookup, media delete;
- error messages;
- template checks;
- webhook signature and payload helpers.

Another GROBERN app can copy that folder and add its own sending logic, as [invoiceSender.ts](../backend/src/whatsapp/invoiceSender.ts) does here.

## Running the tests

```
npm test
```

The tests use a throwaway database and a local fake of the Graph API. They never contact Meta and never send a message.

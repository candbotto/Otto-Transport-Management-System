# SMS module – OpenSMS Android gateway (29 Dec 2026)

Bus breakdown and alternate bus messages to the employees of the affected route, sent from the SIM of an Android
phone through OpenSMS (https://opensms.dev/docs). Free plan, no per-message fee; the carrier plan of the phone's SIM applies.

## Screens
- **Fleet Planning › Breakdown SMS** (Admin, C&B Admin, Super Admin): bus that broke down, alternate bus, places
  (suggested from Bus allocation / that day's trips), message templates, Preview (people, SMS count, call list), Send.
- **Fleet Planning › SMS history**: every message, status at the phone, Retry / Cancel, Export.
- **Admin › SMS setup**: test SMS, test / live mode (live: Super Admin only), test number, SMS per day, transport
  executives, templates, employees (import from Excel with the columns of the "Bus Breakdown SMS" sheet).
- Data entry, approvers and viewers do not see the SMS screens.

## OpenSMS endpoints used (only these, as documented)
| Use | Request |
|---|---|
| Send one SMS | `POST https://opensms.dev/api/v1/messages` body `{ "to": "+91…", "message": "…" }`, headers `Authorization: Bearer <key>`, `Idempotency-Key: <SMS_ID>` → `202 { id, status }` |
| Status | `GET https://opensms.dev/api/v1/messages/:id` → `status` (scheduled, pending, sent, failed, unconfirmed), parts, failureCode, errorLabel, retryable, deliveryStatus |
| Cancel (not yet claimed) | `DELETE https://opensms.dev/api/v1/messages/:id` |

Not used (fields not documented): broadcasts, OpenSMS templates. OTMS keeps its own templates and sends one message per person.

## Safety and limits
- Key: Cloudflare secret `OPENSMS_API_KEY` – server only, never in the browser, never logged.
- Test mode (default): every message goes to the test number, at most 3 per send; the rest are logged "test-skipped".
- Queue in OTMS: 1 SMS a second, ≤ 110 requests a minute (OpenSMS 120), ≤ 150 waiting at the phone; daily SIM limit
  (default 100); unsent messages expire after 4 hours.
- Duplicate guard: same text to the same number within 30 minutes is not sent again; Idempotency-Key per attempt.
- Failed + retryable at the phone: one automatic retry; otherwise Retry on SMS history. Status is asked every 20 s
  until final (OpenSMS has no webhooks yet). Send endpoints: 6 requests a minute per person.

## Sheet tabs (new; existing tabs unchanged)
`SMS_Log`, `SMS_Templates`, `Transport_Employees`, `Breakdown_Events` – columns in `backend/src/config/sheets.map.js`.
App_Settings keys: `smsMode` (test / live), `smsTestTo`, `smsDailyLimit`, `smsExecutives` ("Name:mobile; …").

## Owner steps (only these need the owner)
1. Install the OpenSMS app on the gateway phone, sign in, allow SMS permission; keep it on, charged and online.
2. In the OpenSMS dashboard create an API key for that phone.
3. Put the key in **one** of these places (do not paste it in chat):
   - **GitHub (easiest):** repository › Settings › Secrets and variables › Actions › New repository secret,
     name `OPENSMS_API_KEY`, value = the key. Then Actions › "Deploy backend to Cloudflare" › Run workflow
     (or wait for the next deploy) – it copies the key into Cloudflare.
   - or Cloudflare › Workers › otms-backend › Settings › Variables and secrets › Add **secret** `OPENSMS_API_KEY`.
4. Admin › SMS setup: set the test number, send one Tamil test SMS, check it on your phone.
5. Super Admin switches Mode to **Live**.

## Traccar SMS Gateway (29 Dec 2026) – alternative to OpenSMS, app on Google Play
- Cloud mode: `POST https://www.traccar.org/sms/`, header `Authorization: <Cloud token from the app>`, body `{ "to", "message" }`.
  No job id / status: OTMS records "sent" = handed to the phone.
- Owner: in the app enable the gateway, copy the **Cloud token**; GitHub secret `TRACCAR_SMS_TOKEN`; run "Deploy backend to
  Cloudflare". When TRACCAR_SMS_TOKEN is set, OTMS uses Traccar instead of OpenSMS.

## Android / keypad split (29 Dec 2026)
- Employees with User_Type **Android** follow the WhatsApp channel: a breakdown gives them the **channel post** (Copy message,
  Open WhatsApp channel, Mark as posted) instead of an SMS. **Keypad** users and executives get the SMS. A tick box can SMS
  Android users too. App_Settings `smsChannelLink` = the channel link (Admin › SMS setup). Posting on the channel is done by
  hand – WhatsApp has no free API to post to a channel.

## 29 Dec 2026 – Traccar disconnected; keypad SMS from the owner's phone
- The deploy removes `TRACCAR_SMS_TOKEN` from Cloudflare and no longer copies it. (Delete the GitHub secret by hand.)
- Breakdown screen: **Keypad users get the SMS from** – "My phone (Google Messages)" (default): the **Copy & open Google
  Messages** button opens Messages with all keypad numbers and the text (`sms:` link); "Mark as sent" records it.
  Android users: **Copy & open WhatsApp channel**, then "Mark as posted". Test mode: Messages opens with the test number only.

## 29 Dec 2026 – OpenSMS disconnected too
- The deploy removes `OPENSMS_API_KEY` from Cloudflare and no longer copies it (delete the GitHub secret by hand).
- No automatic gateway: keypad users via Google Messages from the owner's phone, Android users via the WhatsApp channel.
  The gateway code stays; adding a gateway key again needs the workflow step back.

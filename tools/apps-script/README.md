# OTMS – 10 am pending-work mail (Google Apps Script)

The mail is prepared by OTMS and sent by this small script, which runs in the sender's own Google account. HO cannot give OTMS permission to use Gmail, so the owner allowed Apps Script for this one job only (28 Dec 2026).

- **OTMS decides** who gets a mail, what is in it (the Cambria table and the Excel file), and whether it is test or live.
- **The script only sends**, every day around 10:00 IST. Afterwards it tells OTMS what it sent, and the Storage page shows it.
- **Test mode** (until the owner switches to live): every mail goes to the sender's own mailbox, marked with whom it was for.

## One-time setup (about 5 minutes)

**1. Make a private key.** This is a long random word of at least 20 characters, letters and digits. It lets only this script read the list from OTMS. Keep it private and don't send it on chat or by email.

**2. Save the key in Cloudflare.**
- Go to dash.cloudflare.com › Workers & Pages › **otms-backend** › Settings › **Variables and Secrets** › **Add**.
- Type: **Secret**. Name: `DIGEST_KEY`. Value: your key.
- Press **Deploy** (or **Save**).

**3. Create the script.** Do this signed in as the sender account.
- Go to script.google.com › **New project** and name it "OTMS 10 am mail".
- Replace everything in `Code.gs` with the `Code.gs` from this folder.
- Project Settings (gear icon): tick **Show "appsscript.json" manifest file**. Then replace the contents of `appsscript.json` with the file from this folder. This sets the time zone to India and asks only for "send mail" permission, not for reading your mail.
- Project Settings › **Script properties** › **Add script property**. Property: `OTMS_KEY`. Value: the same key as in step 2.

**4. Check the connection.** This sends nothing.
- Choose `checkConnection` in the function list at the top, then press **Run**.
- Google asks you to allow the script, once. Allow it.
- The log shows today's list: who each mail is for, and where it would go.

**5. Switch on the daily mail.**
- Choose `setupDailyTrigger`, then press **Run**.
- From then on, `sendPendingWork` runs every day between 10:00 and 10:15 IST.

## Other functions

| Function | What it does |
|---|---|
| `testToMe` | Sends today's mails **only to your own mailbox**, marked [TEST]. It doesn't count as the day's send. |
| `stopDailyMail` | Removes the daily timer. |

## Good to know

- An ordinary Google account can send about 100 mails a day through scripts. OTMS needs only a few.
- If the key is wrong, the script stops with "OTMS refused the key" and sends nothing.
- If HO has switched off Apps Script for the organisation, step 4 fails. In that case the mail needs another route, such as Brevo.

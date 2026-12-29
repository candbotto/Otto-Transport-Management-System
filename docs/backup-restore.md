# Backup and restore

Written 30 Dec 2026 (audit priority 3). This guide says what is backed up, how to get data back, and how to practise
a restore without touching the live sheet.

## What is backed up

| What | Where the copy is | How long | Notes |
|---|---|---|---|
| Every tab of the **main sheet** (trips, fuel, masters, bills, approvals …), deleted rows included | The OTMS server's own Cloudflare storage, apart from Google | 30 nights | Taken once a night, soon after 23:00 IST. A Super Admin or C&B Admin can also press **Back up now**. |
| Every Google Sheet (main, archive, auth) | Google Sheets **version history** | As Google keeps it | File › Version history › See version history. |
| The code and settings | GitHub (every change is a commit) | Always | See `docs/deployment.md` for rolling back code. |

Not in the nightly backup, on purpose: the **auth sheet** (passwords and sign-in sessions are never copied out) and the
**archive sheet** (it changes only when old months are moved there). For those two, use Google's version history.

## Get a backup file

1. Sign in as Super Admin or C&B Admin.
2. Open **Admin › Storage**, card **Daily backups**.
3. Press **Download Excel** next to the night you want. The file is `OTMS backup YYYY-MM-DD.xlsx`.

The file has one sheet per tab, with the same tab names. On each sheet:

- rows 1–3 are a title, a "Taken …" line and a blank line;
- **row 4 is the tab's own header row**, and every row under it is a sheet row exactly as it was stored that night
  (IDs, leading zeros and long numbers stay as text).

## Restore – always into a copy first

Never paste straight over the live sheet. Work in a copy, check it, then move only the rows you need.

1. In Google Drive, make a copy of the main sheet (File › Make a copy). Name it `OTMS restore check YYYY-MM-DD`.
2. Open the backup Excel file. Go to the sheet for the tab you need (for example `Trip_Transactions`).
3. Delete rows 1–3, so the header is in row 1.
4. In the copy, open the same tab, select all, delete, then paste the backup rows starting at cell A1
   (Edit › Paste special › Values only).
5. Check the copy: row count, a few known entries, the last date entered. The header row must be the same as in the
   live tab, column for column.
6. When the copy is right, decide with the Super Admin which rows go back into the live sheet:
   - **A few rows were wrongly changed or deleted:** copy just those rows from the copy into the live tab (find them by
     their ID in column A).
   - **A whole tab was spoiled:** replace the whole tab, at a quiet time when no one is entering data, then press
     **Refresh** in OTMS.
7. Open the matching OTMS screen and check the figures.

For a mistake made today (after last night's backup), use Google's version history instead: open the version from
just before the mistake, and copy the rows back from there.

Changing the live sheet is a Level 3 step: only the Super Admin does it, and only after checking the copy.

## Practice drill (every 3 months, about 15 minutes)

Do this on a copy only. Nothing in the live sheet changes.

1. Admin › Storage › Daily backups: note yesterday's row count, then **Download Excel** for yesterday.
2. Make a copy of the main sheet as in step 1 above.
3. Restore one tab (for example `Fuel_Transactions`) into the copy as in steps 2–4 above.
4. Check: the number of rows under the header equals the live tab's rows as of last night, and three entries picked
   at random match the live sheet.
5. Write the date and the result in the drill log below. Then delete the copy (it holds company data).

| Date | Done by | Tab restored | Rows matched? | Notes |
|---|---|---|---|---|
| | | | | |

## Automatic check

`backend/tests/backup-restore.test.js` runs on every change (CI). It takes a backup of test tabs holding awkward values
(leading zeros, 18-digit numbers, Tamil text, commas, quotes, empty cells, date-like text), builds the Excel file the
same way the Storage screen does, opens it again, and checks every tab gives back the same rows, cell for cell, from
row 4 down. `backend/tests/backup.test.js` checks that no password data is copied and only the newest 30 nights are
kept. These tests use fake data only.

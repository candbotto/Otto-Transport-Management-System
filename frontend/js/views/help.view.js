import { h, mount } from '../core/dom.js';
import { auth } from '../core/auth.js';

/**
 * User guide (27 Dec 2026; updated 30 Dec 2026 – Excel import, not-entered notes, new address, backups): one short guide per role, in English and Tamil, printable.
 * Opens on the guide for the signed-in role; anyone can read the others.
 * Opened from the user menu (top right) › User guide.
 */
const GUIDES = {
  entry: {
    en: {
      title: 'Data entry team',
      who: 'For the team that types the daily entries and sends the monthly bills.',
      parts: [
        ['Every day – Daily Entry', [
          'Open **Daily Entry** and pick the tab: Trips, Fuel, FASTag, Maintenance, Food allowance, Cleaning, Overtime or Other expenses.',
          'Press **Add trip** / **Add entry**, fill the form and **Save**. Choose the vehicle and driver from the list – do not type a new spelling.',
          'Made a mistake? Open the entry and press **Edit**. You can view, edit and download, but not delete. Ask an Admin if a row must be removed.',
          'Red messages tell you what to fix (for example "closing KM is less than starting KM"). The entry is not saved until it is fixed.',
        ]],
        ['Many entries at once – Import from Excel', [
          'On **Trips** or **Fuel**, press **Import from Excel** and then **Download template**. Fill one row per trip or fuel fill; keep the column names.',
          'Choose the filled file and press **Preview**. Nothing is saved yet: you see how many rows will be added and which rows have a problem, with the reason.',
          'Rows that overlap an existing trip, repeat a fuel bill number, or fall in a locked month are never added. Fix them in the file or enter them by hand.',
          'Press **Import** to save the good rows. The same file imported twice does not add the rows again.',
        ]],
        ['Every week – duty plan', [
          'Open **Fleet Planning › Duty plan**, choose the week, check the bus for each driver (pick from the list if needed) and **Save**.',
          'Press **Send to approve**. Once the Factory Head approves it, the plan is locked.',
        ]],
        ['Month end – Monthly Bills', [
          'Open **Monthly Bills › Bills**. Cleaning, Maintenance, Food allowance and Overtime each have a bill for the month (Trips, Fuel and FASTag are not sent for approval).',
          'Open the bill, read the **checks** (missing days, duplicates, odometer going back). Fix the entries first if anything is red.',
          'Every Maintenance, Overtime, Cleaning and Food entry needs its copies, attached in the form under **Documents** before **Save**: Maintenance – bill copy; Overtime – vehicle entry pass and gate entry register (GPS data if available); Cleaning – gate entry register and alcohol check report (once for the whole daily sheet); Food allowance – gate entry register (bus GPS if available). The bill lists them all and cannot be sent while a new entry has none.',
          'Press **Send for approval**. It goes to the Manager – Fleet, then the Sr. Manager – Admin, then the Head – Factory & WH.',
          'If it is **sent back**, the bell (top right) shows who sent it back and why. Fix the entries and send again.',
          'After the final approval the month is **locked** – entries of that month can no longer be changed.',
        ]],
        ['Prints and downloads', [
          '**Payment sheet (Print / Save as PDF)** on Cleaning amount and Food allowance gives the sheet for signature.',
          '**Download Excel** gives every table of the tab in one Excel file.',
        ]],
      ],
    },
    ta: {
      title: 'டேட்டா என்ட்ரி குழு',
      who: 'தினசரி என்ட்ரிகளை பதிவு செய்து, மாத பில்களை அனுப்பும் குழுவுக்கு.',
      parts: [
        ['தினமும் – Daily Entry', [
          '**Daily Entry** திறந்து டேபை தேர்வு செய்யுங்கள்: Trips, Fuel, FASTag, Maintenance, Food allowance, Cleaning, Overtime அல்லது Other expenses.',
          '**Add trip** / **Add entry** அழுத்தி படிவத்தை நிரப்பி **Save** செய்யுங்கள். வாகனம், டிரைவரை பட்டியலிலிருந்தே தேர்வு செய்யுங்கள் – புதிதாக டைப் செய்ய வேண்டாம்.',
          'தவறு நடந்தால் அந்த என்ட்ரியைத் திறந்து **Edit** அழுத்துங்கள். பார்க்க, திருத்த, டவுன்லோட் செய்ய முடியும்; நீக்க முடியாது. நீக்க வேண்டுமெனில் Admin-இடம் கேளுங்கள்.',
          'சிவப்பு செய்தி எதைச் சரிசெய்ய வேண்டும் என்று சொல்லும் (உதா: "closing KM, starting KM-ஐ விட குறைவு"). சரிசெய்யும் வரை சேமிக்காது.',
        ]],
        ['ஒரே நேரத்தில் பல என்ட்ரிகள் – Import from Excel', [
          '**Trips** அல்லது **Fuel**-இல் **Import from Excel** அழுத்தி **Download template** எடுங்கள். ஒவ்வொரு டிரிப் / ஃபியூல் நிரப்புதலுக்கும் ஒரு வரி நிரப்புங்கள்; நெடுவரிசைப் பெயர்களை மாற்ற வேண்டாம்.',
          'நிரப்பிய கோப்பைத் தேர்வு செய்து **Preview** அழுத்துங்கள். இன்னும் எதுவும் சேமிக்கப்படாது: எத்தனை வரிகள் சேரும், எந்த வரியில் என்ன சிக்கல் என்று காட்டும்.',
          'ஏற்கனவே உள்ள டிரிப்புடன் மோதும் வரிகள், மீண்டும் வரும் ஃபியூல் பில் எண், லாக் ஆன மாதத்தின் வரிகள் ஒருபோதும் சேராது. கோப்பில் சரிசெய்யுங்கள் அல்லது கையால் பதிவு செய்யுங்கள்.',
          'சரியான வரிகளைச் சேமிக்க **Import** அழுத்துங்கள். அதே கோப்பை இரண்டு முறை இம்போர்ட் செய்தாலும் வரிகள் மீண்டும் சேராது.',
        ]],
        ['வாரம்தோறும் – டியூட்டி பிளான்', [
          '**Fleet Planning › Duty plan** திறந்து வாரத்தைத் தேர்வு செய்து, ஒவ்வொரு டிரைவருக்கும் பஸ்ஸை சரிபார்த்து (தேவையெனில் பட்டியலில் தேர்வு செய்து) **Save** செய்யுங்கள்.',
          '**Send to approve** அழுத்துங்கள். Factory Head அனுமதித்ததும் பிளான் லாக் ஆகும்.',
        ]],
        ['மாத இறுதி – Monthly Bills', [
          '**Monthly Bills › Bills** திறக்கவும். Cleaning, Maintenance, Food allowance, Overtime ஒவ்வொன்றுக்கும் மாத பில் உண்டு (Trips, Fuel, FASTag அனுமதிக்கு அனுப்பப்படாது).',
          'பில்லைத் திறந்து **checks**-ஐ (விடுபட்ட நாட்கள், இரட்டை என்ட்ரி, ஓடோமீட்டர் பின்னோக்கி) படியுங்கள். சிவப்பு இருந்தால் முதலில் என்ட்ரிகளைச் சரிசெய்யுங்கள்.',
          'ஒவ்வொரு Maintenance, Overtime, Cleaning, Food என்ட்ரிக்கும் படிவத்தில் **Documents** பகுதியில் **Save**-க்கு முன் நகல்களைச் சேர்க்க வேண்டும்: Maintenance – பில் நகல்; Overtime – வாகன நுழைவு பாஸ், கேட் என்ட்ரி பதிவேடு (இருந்தால் GPS); Cleaning – கேட் என்ட்ரி பதிவேடு, ஆல்கஹால் சோதனை அறிக்கை (தினசரி ஷீட்டுக்கு ஒரு முறை); Food allowance – கேட் என்ட்ரி பதிவேடு (இருந்தால் பஸ் GPS). பில் அவை அனைத்தையும் காட்டும்; புதிய என்ட்ரிக்கு நகல் இல்லையெனில் பில்லை அனுப்ப முடியாது.',
          '**Send for approval** அழுத்துங்கள். அது Manager – Fleet, பிறகு Sr. Manager – Admin, பிறகு Head – Factory & WH-க்குச் செல்லும்.',
          'திருப்பி அனுப்பப்பட்டால் (**sent back**), மேலே வலதுபுற மணி (bell) யார், ஏன் என்று காட்டும். சரிசெய்து மீண்டும் அனுப்புங்கள்.',
          'இறுதி அனுமதிக்குப் பிறகு அந்த மாதம் **லாக்** ஆகும் – அந்த மாத என்ட்ரிகளை மாற்ற முடியாது.',
        ]],
        ['பிரிண்ட் மற்றும் டவுன்லோட்', [
          'Cleaning amount, Food allowance-இல் **Payment sheet (Print / Save as PDF)** கையெழுத்துக்கான ஷீட்டைத் தரும்.',
          '**Download Excel** அந்த டேபின் எல்லா அட்டவணைகளையும் ஒரே Excel கோப்பாகத் தரும்.',
        ]],
      ],
    },
  },
  manager: {
    en: {
      title: 'Managers – Level 1 and Level 2 approvers',
      who: 'For the Manager – Fleet (1st approver) and the Sr. Manager – Admin (2nd approver).',
      parts: [
        ['Know what is waiting', [
          'The **bell** (top right) shows a red number when a bill or duty plan waits for you.',
          'Level 2 is told only after Level 1 approves. The Factory Head is told only after both approve.',
        ]],
        ['Approve a monthly bill or duty plan', [
          'Click the item in the bell, or open **Approvals › Bills & duty plans**.',
          'Read the total, the **checks** and the breakdown. Under **Documents** press **View** or **Download** to see the bill copy, gate register and other papers.',
          'Press **Approve** (you can add a comment) – it moves to the next level automatically.',
          'Or press **Send back** with a clear reason. The data entry team sees the reason in their bell, fixes it and sends again.',
        ]],
        ['Other approvals', [
          '**Approvals › Overtime entries** – approve or reject overtime entries. Only approved overtime is paid.',
          '**Approvals › Maintenance job cards** – approve job cards.',
        ]],
        ['Reports', [
          'Prints show the approval stamps with designations and dates (no names), and leave space for seal and signature.',
          'Report tabs have **Download Excel**, **Excel with working** (live formulas and a sheet explaining each figure), **PDF**, **PPT (2 slides)** and **CSV**. Lists and bills have **Export** – Excel or PDF.',
          'A yellow note **Not fully entered for this period** above a report means some entries are missing (for example fuel entered only up to the 10th). The figures will change when the rest is entered – ask the data entry team before using them.',
        ]],
      ],
    },
    ta: {
      title: 'மேலாளர்கள் – நிலை 1, நிலை 2 அனுமதியாளர்கள்',
      who: 'Manager – Fleet (முதல் அனுமதியாளர்), Sr. Manager – Admin (இரண்டாம் அனுமதியாளர்) ஆகியோருக்கு.',
      parts: [
        ['காத்திருப்பதை அறிய', [
          'உங்களுக்காக பில் அல்லது டியூட்டி பிளான் காத்திருந்தால் மேலே வலதுபுற **மணி (bell)** சிவப்பு எண்ணைக் காட்டும்.',
          'நிலை 1 அனுமதித்த பிறகே நிலை 2-க்குத் தெரிவிக்கப்படும். இருவரும் அனுமதித்த பிறகே Factory Head-க்குத் தெரிவிக்கப்படும்.',
        ]],
        ['மாத பில் / டியூட்டி பிளான் அனுமதிக்க', [
          'மணியில் உள்ளதைக் கிளிக் செய்யுங்கள், அல்லது **Approvals › Bills & duty plans** திறக்கவும்.',
          'மொத்தம், **checks**, விவரங்களைப் படியுங்கள். **Documents**-இல் **View** அல்லது **Download** அழுத்தி பில் நகல், கேட் பதிவேடு போன்றவற்றைப் பார்க்கலாம்.',
          '**Approve** அழுத்துங்கள் (கருத்தும் எழுதலாம்) – அது தானாக அடுத்த நிலைக்குச் செல்லும்.',
          'அல்லது தெளிவான காரணத்துடன் **Send back** அழுத்துங்கள். டேட்டா என்ட்ரி குழு அதைத் தங்கள் மணியில் பார்த்து, சரிசெய்து மீண்டும் அனுப்பும்.',
        ]],
        ['மற்ற அனுமதிகள்', [
          '**Approvals › Overtime entries** – ஓவர்டைம் என்ட்ரிகளை அனுமதிக்க / நிராகரிக்க. அனுமதித்த ஓவர்டைம் மட்டுமே பணம் வழங்கப்படும்.',
          '**Approvals › Maintenance job cards** – ஜாப் கார்டுகளை அனுமதிக்க.',
        ]],
        ['ரிப்போர்ட்டுகள்', [
          'பிரிண்ட்டுகளில் அனுமதி முத்திரைகள் பதவி, தேதியுடன் வரும் (பெயர் இல்லை); சீல், கையெழுத்துக்கு இடம் இருக்கும்.',
          'ரிப்போர்ட் டேபுகளில் **Download Excel**, **Excel with working** (ஃபார்முலாக்களுடன்), **PDF**, **PPT (2 slides)**, **CSV** உள்ளன. பட்டியல்கள், பில்களில் **Export** – Excel அல்லது PDF.',
          'ரிப்போர்ட்டின் மேலே **Not fully entered for this period** என்ற மஞ்சள் குறிப்பு இருந்தால், சில என்ட்ரிகள் இன்னும் பதிவாகவில்லை (உதா: ஃபியூல் 10-ஆம் தேதி வரை மட்டும்). மீதி பதிவானதும் எண்கள் மாறும் – பயன்படுத்தும் முன் டேட்டா என்ட்ரி குழுவிடம் கேளுங்கள்.',
        ]],
      ],
    },
  },
  head: {
    en: {
      title: 'Factory Head – final approval',
      who: 'For the Head – Factory & WH. You give the final approval of monthly bills and duty plans.',
      parts: [
        ['When something waits for you', [
          'A bill comes to you only after **both managers** have approved it. The **bell** (top right) shows a red number.',
          'Click it to open the bill. You see the total, the checks, and who approved it and when at Level 1 and Level 2.',
        ]],
        ['Decide', [
          '**Approve** – the bill is final and the month (or week, for a duty plan) is **locked**: nobody can change those entries.',
          '**Send back** with a reason – it goes back to the data entry team; after fixing, it starts again from Level 1.',
        ]],
        ['Prints', [
          'Approved bills print with the three approval stamps and space for seal and signature.',
        ]],
      ],
    },
    ta: {
      title: 'Factory Head – இறுதி அனுமதி',
      who: 'Head – Factory & WH அவர்களுக்கு. மாத பில்கள், டியூட்டி பிளான்களுக்கு இறுதி அனுமதி நீங்கள் தருகிறீர்கள்.',
      parts: [
        ['உங்களுக்காக காத்திருக்கும்போது', [
          '**இரு மேலாளர்களும்** அனுமதித்த பிறகே பில் உங்களுக்கு வரும். மேலே வலதுபுற **மணி (bell)** சிவப்பு எண்ணைக் காட்டும்.',
          'அதைக் கிளிக் செய்து பில்லைத் திறக்கவும். மொத்தம், checks, நிலை 1, நிலை 2-இல் யார் எப்போது அனுமதித்தார்கள் என்பதைப் பார்க்கலாம்.',
        ]],
        ['முடிவு', [
          '**Approve** – பில் இறுதியாகும்; அந்த மாதம் (டியூட்டி பிளானுக்கு அந்த வாரம்) **லாக்** ஆகும்: அந்த என்ட்ரிகளை யாரும் மாற்ற முடியாது.',
          'காரணத்துடன் **Send back** – டேட்டா என்ட்ரி குழுவுக்குத் திரும்பும்; சரிசெய்த பிறகு மீண்டும் நிலை 1-இலிருந்து தொடங்கும்.',
        ]],
        ['பிரிண்ட்', [
          'அனுமதிக்கப்பட்ட பில்கள் மூன்று அனுமதி முத்திரைகளுடனும் சீல், கையெழுத்து இடத்துடனும் பிரிண்ட் ஆகும்.',
        ]],
      ],
    },
  },
  admin: {
    en: {
      title: 'Admin and Super Admin',
      who: 'For the Admin, Super Admin and C&B Admin users who look after OTMS.',
      parts: [
        ['Users', [
          '**Admin › Users** – add a user, set the role, turn a user off. **Set password** gives a temporary password; the user must change it at the first sign-in.',
          'Forgot password? The user asks an Admin, who sets a new temporary password. Never share passwords on chat.',
        ]],
        ['Bills and approvals', [
          'You see every bill (**All bills**). You can approve at any level when an approver is away (override), and **Reopen (Admin)** an approved bill to allow a correction.',
          'The approvers are set in Alert settings (Level 1, Level 2, Level 3 user).',
          '**Admin › Month lock** locks or opens a month by hand.',
        ]],
        ['Data clean-up', [
          '**Admin › Data clean-up** lists entries whose driver or vehicle was typed but not linked to the master.',
          'Sure matches come ticked; check the others, pick the right master and press **Link selected**. Only the master ID is added – names, amounts and dates do not change.',
          'Fuel data 2024–2026, FASTag, locked months and bills in approval are never changed.',
        ]],
        ['Backups and system health (C&B)', [
          '**Storage** opens with the health panel: status, speed, errors, Google limit hits, last backup. A red number on the Storage menu means a problem in the last 24 hours.',
          'A backup of the whole sheet is made every night at 23:00 and kept 30 days. **Back up now** makes one at once; any day can be downloaded as Excel.',
          'To get data back, restore into a **copy** of the sheet first, never straight into the live sheet. The steps and a 15-minute practice drill (every 3 months) are in the backup guide (docs/backup-restore.md).',
        ]],
        ['Reports and safety', [
          'Cost reports show **Not fully entered for this period** when some entries are missing for the dates chosen. Check with the data entry team before sending the figures on.',
          'Only the owner and the OTMS service account may edit the Google Sheets. Everyone else works through OTMS, so every change is logged and the role rules apply.',
          'When Google sign-in is turned on for Admins, sign in with **Sign in with Google** and keep Google 2-Step Verification on.',
        ]],
      ],
    },
    ta: {
      title: 'அட்மின் மற்றும் சூப்பர் அட்மின்',
      who: 'OTMS-ஐ கவனித்துக்கொள்ளும் Admin, Super Admin, C&B Admin பயனர்களுக்கு.',
      parts: [
        ['பயனர்கள்', [
          '**Admin › Users** – பயனரைச் சேர்க்க, ரோல் அமைக்க, பயனரை நிறுத்த. **Set password** தற்காலிக பாஸ்வேர்டு தரும்; முதல் உள்நுழைவில் பயனர் அதை மாற்ற வேண்டும்.',
          'பாஸ்வேர்டு மறந்தால் பயனர் Admin-இடம் கேட்க வேண்டும்; Admin புதிய தற்காலிக பாஸ்வேர்டு அமைப்பார். பாஸ்வேர்டை சாட்டில் பகிர வேண்டாம்.',
        ]],
        ['பில்கள் மற்றும் அனுமதிகள்', [
          'எல்லா பில்களையும் (**All bills**) பார்க்கலாம். அனுமதியாளர் இல்லாதபோது எந்த நிலையிலும் அனுமதிக்கலாம் (override); திருத்தம் தேவைப்பட்டால் அனுமதித்த பில்லை **Reopen (Admin)** செய்யலாம்.',
          'அனுமதியாளர்கள் Alert settings-இல் (Level 1, Level 2, Level 3 user) அமைக்கப்படுகிறார்கள்.',
          '**Admin › Month lock** மூலம் மாதத்தை கைமுறையாக லாக் / திறக்கலாம்.',
        ]],
        ['டேட்டா சுத்தம் (Data clean-up)', [
          '**Admin › Data clean-up** – டிரைவர் அல்லது வாகனம் டைப் செய்யப்பட்டு மாஸ்டருடன் இணைக்கப்படாத என்ட்ரிகளைக் காட்டும்.',
          'உறுதியான பொருத்தங்கள் டிக் செய்யப்பட்டிருக்கும்; மற்றவற்றைச் சரிபார்த்து சரியான மாஸ்டரைத் தேர்வு செய்து **Link selected** அழுத்துங்கள். மாஸ்டர் ID மட்டுமே சேர்க்கப்படும் – பெயர், தொகை, தேதி மாறாது.',
          '2024–2026 ஃபியூல் டேட்டா, FASTag, லாக் ஆன மாதங்கள், அனுமதியில் உள்ள பில்கள் ஒருபோதும் மாற்றப்படாது.',
        ]],
        ['பேக்கப் மற்றும் சிஸ்டம் நிலை (C&B)', [
          '**Storage** திறந்தால் நிலைப் பலகை வரும்: நிலை, வேகம், பிழைகள், Google வரம்பு, கடைசி பேக்கப். Storage மெனுவில் சிவப்பு எண் இருந்தால் கடந்த 24 மணி நேரத்தில் சிக்கல் உள்ளது.',
          'ஒவ்வொரு இரவும் 23:00-க்கு முழு ஷீட்டின் பேக்கப் எடுக்கப்பட்டு 30 நாட்கள் வைக்கப்படும். **Back up now** உடனே ஒன்றை எடுக்கும்; எந்த நாளையும் Excel-ஆக டவுன்லோட் செய்யலாம்.',
          'டேட்டாவைத் திரும்பப் பெற, முதலில் ஷீட்டின் **நகலில்** (copy) மீட்டெடுங்கள்; நேரடியாக லைவ் ஷீட்டில் வேண்டாம். படிகளும் 15 நிமிட பயிற்சியும் (3 மாதத்துக்கு ஒரு முறை) பேக்கப் வழிகாட்டியில் (docs/backup-restore.md) உள்ளன.',
        ]],
        ['ரிப்போர்ட்டுகள் மற்றும் பாதுகாப்பு', [
          'தேர்ந்தெடுத்த தேதிகளுக்கு சில என்ட்ரிகள் இல்லையெனில் காஸ்ட் ரிப்போர்ட்டுகளில் **Not fully entered for this period** என்று வரும். எண்களை அனுப்பும் முன் டேட்டா என்ட்ரி குழுவிடம் சரிபாருங்கள்.',
          'Google Sheets-ஐ உரிமையாளரும் OTMS சர்வீஸ் அக்கவுண்டும் மட்டுமே திருத்தலாம். மற்ற அனைவரும் OTMS மூலமே வேலை செய்ய வேண்டும் – ஒவ்வொரு மாற்றமும் பதிவாகும், ரோல் விதிகள் பொருந்தும்.',
          'Admin-களுக்கு Google sign-in இயக்கப்பட்டதும், **Sign in with Google** மூலம் உள்நுழையுங்கள்; Google 2-Step Verification-ஐ இயக்கத்தில் வைத்திருங்கள்.',
        ]],
      ],
    },
  },
};

const COMMON = {
  en: ['For everyone', [
    'Open OTMS at **otms-web.candb-otms.workers.dev** and bookmark it (the old github.io address will stop working).',
    'Sign in with the user name and password given by the Admin. Change it from the menu at the top right › **Change password**.',
    'On a phone or computer, choose **Install as app** in the same menu (Chrome / Edge) to open OTMS like an app.',
    'If a screen looks old after an update, press **Refresh** or reload the page.',
  ]],
  ta: ['அனைவருக்கும்', [
    'OTMS-ஐ **otms-web.candb-otms.workers.dev** என்ற முகவரியில் திறந்து புக்மார்க் செய்யுங்கள் (பழைய github.io முகவரி இனி வேலை செய்யாது).',
    'Admin தந்த பயனர் பெயர், பாஸ்வேர்டுடன் உள்நுழையுங்கள். மேலே வலதுபுற மெனு › **Change password** மூலம் மாற்றலாம்.',
    'போன் அல்லது கணினியில், அதே மெனுவில் **Install as app** (Chrome / Edge) தேர்வு செய்தால் OTMS-ஐ ஆப் போல திறக்கலாம்.',
    'அப்டேட்டுக்குப் பிறகு திரை பழையதாகத் தெரிந்தால் **Refresh** அழுத்துங்கள் அல்லது பக்கத்தை ரீலோட் செய்யுங்கள்.',
  ]],
};

function roleGuide(role) {
  const r = String(role || '').toUpperCase();
  if (['SUPER_ADMIN', 'ADMIN'].includes(r)) return 'admin';
  if (r === 'CB_ADMIN') return 'manager'; // 29 Dec 2026: no cost reports for C&B Admin, so the guide without them
  if (r === 'APPROVER') return 'head';
  if (r === 'MANAGER') return 'manager';
  return 'entry';
}

const rich = (t) => String(t).split('**').map((x, i) => (i % 2 ? h('b', {}, x) : x));

export async function render(outlet) {
  let lang = 'en';
  try { lang = localStorage.getItem('otms.guide.lang') || 'en'; } catch { /* storage blocked */ }
  let which = roleGuide((auth.user || {}).role);
  const body = h('div', { class: 'guide' });
  const langSel = h('select', { 'aria-label': 'Language', onchange: (e) => { lang = e.target.value; try { localStorage.setItem('otms.guide.lang', lang); } catch { /* */ } draw(); } },
    h('option', { value: 'en', selected: lang === 'en' }, 'English'), h('option', { value: 'ta', selected: lang === 'ta' }, 'தமிழ்'));
  const whichSel = h('select', { 'aria-label': 'Guide for', onchange: (e) => { which = e.target.value; draw(); } },
    Object.entries(GUIDES).map(([k, g]) => h('option', { value: k, selected: k === which }, g.en.title)));

  function draw() {
    const g = GUIDES[which][lang];
    const [ct, cl] = COMMON[lang];
    mount(body,
      h('h2', {}, `${lang === 'ta' ? 'பயனர் வழிகாட்டி' : 'User guide'} – ${g.title}`),
      h('p', { class: 'note' }, g.who),
      g.parts.map(([title, steps]) => h('section', { class: 'card guide-part' }, h('h3', {}, title), h('ol', {}, steps.map((s) => h('li', {}, rich(s)))))),
      h('section', { class: 'card guide-part' }, h('h3', {}, ct), h('ul', {}, cl.map((s) => h('li', {}, rich(s))))));
  }

  mount(outlet,
    h('header', { class: 'filter-bar no-print' }, h('div', { class: 'filters' },
      h('label', {}, h('b', {}, 'Guide for '), whichSel), h('label', {}, h('b', {}, 'Language '), langSel),
      h('button', { class: 'btn', type: 'button', onclick: () => window.print() }, 'Print / Save as PDF'))),
    body);
  draw();
}

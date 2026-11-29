# Google Play store listing and declarations

What is entered in Play Console for the Android app (#50, #43, #44, #45); the App Store
listing is in `docs/app-store-listing.md`. It describes only what
the Android build does.

## Status in Play Console (2026-11-29)

| Item | Status |
|---|---|
| Default language | English (United States); en-GB removed |
| Store listing text (name, short and full description) | Saved as draft (en-US) |
| App icon, feature graphic, screenshots | Done: Napchime icon; 4 phone screenshots from the demo week (`docs/store/play/`, made by CI as `store-screenshots-android`) |
| Category and tags | Parenting; tags Baby care, Parenting, Sleep |
| Contact details | info@iter-it.nl, website; published |
| Privacy policy, Ads, Sign-in details, Target audience, Data safety, Advertising ID (no), Government (no), Financial features (none), Health apps (sleep management; nutrition and weight), trader status (yes), content rating | Saved; go to Google with the first review |
| Production release | 0.15.0 (versionCode 26) to 177 countries and regions, France left out; sent for review with the listing and all declarations on 2026-11-29. Managed publishing off: it goes live when Google approves |
| Content rating (IARC) | Done: "All other app types", every question No; Everyone, PEGI 3, USK all ages, 3+ elsewhere. Contact for rating authorities: info@iter-it.nl |

Saved declarations sit in Publishing overview until they are sent for review; internal
testing works without that review. The listing description uses Play's `<b>` tags for the
headings below.

## App details

| Field | Value |
|---|---|
| App name (max 30) | Napchime |
| Default language | English (United States) |
| App or game | App |
| Free or paid | Free |
| Category | Parenting |
| Tags | Baby tracker, Sleep tracker, Parenting |
| Contact email | info@iter-it.nl (shown on the listing) |
| Developer | ITER IT, the Netherlands |
| Website | https://github.com/benedictvantrigt/BabyTracker |
| Privacy policy | https://benedictvantrigt.github.io/BabyTracker/privacy/ |

## Short description (max 80)

> Baby day rhythm, nap reminders and a private log you share with your partner.

(78 characters)

## Full description (max 4000)

> Napchime keeps track of your baby's day and tells you when the next nap is due.
>
> **A day rhythm for your baby's age**
> Follow an example nap schedule for your baby's age, from the first weeks up to 4 years.
> Napchime shows today's planned naps and bedtime, what your baby has slept so far, and
> reminds you when the next nap or feed is coming up.
>
> **Log everything with one tap**
> - Feeds: breastfeeding (side and timer), bottle with breast milk or formula, and solids
> - Sleep, with a timer that keeps running on the lock screen
> - Diapers
> - Tummy time, pumping, temperature and growth
> - Notes and tags on any entry
>
> **See the day at a glance**
> The Today screen shows the time since the last feed, sleep and diaper, today's totals and
> what's next. Choose which cards you see and in which order. With the home-screen widget
> you start a sleep or log a diaper without opening the app.
>
> **Share with your partner, privately**
> Link a second phone by scanning a QR code. Entries appear on both phones, and reminders
> reach both of you. Everything is end-to-end encrypted: only your phones can read it.
>
> **No account, no ads, no tracking**
> Your data stays on your phones. There is no sign-up, no advertising and no analytics.
>
> The sleep schedule is general guidance, not medical advice. Every baby is different; ask
> your doctor or nurse if you have concerns.

The age range matches the stages in `mobile/src/domain/sleep-schedule.ts` (0 weeks to
3–4 years).

## Graphics (to make)

- App icon 512×512 PNG (from `mobile/assets/images/icon.png`)
- Feature graphic 1024×500
- Phone screenshots, at least 2 (recommended 4–8), 16:9 or 9:16: Today screen, sleep plan,
  timeline, an entry form, partner sync

## App content declarations

| Declaration | Answer |
|---|---|
| Privacy policy | URL above |
| Ads | No ads |
| Advertising ID | No (the bundle has no `AD_ID` permission) |
| Sign-in details (was App access) | "Yes, restricted" because partner sync needs a QR code and a second phone; reviewer note below (Play allows 500 characters) |
| Content rating (IARC) | Utility/productivity-type app; no violence, sexual content, gambling, user-to-user chat or location sharing. Expected rating: Everyone / PEGI 3 |
| Target audience | 18 and over (parents). Not designed for children, so the Families policy does not apply |
| News app | No |
| Government app | No |
| Financial features | None |
| Health apps | Health and fitness → Sleep management, and Nutrition and weight management (feeds, growth). Not a medical device; no diagnosis or treatment |
| Data safety | See below |

### Reviewer note (Sign-in details)

As entered in Play Console (name "No sign-in; partner sync by QR code"):

> No account or password exists. Open the app, enter any baby name and birth date: all
> features work. Partner sync is optional and pairs two phones by QR code, no login: on phone
> A open Settings > Partner sync > Invite partner; on phone B install the app, choose "Join
> your partner" on the first screen and scan the QR code shown on phone A. Entries then
> appear on both phones. To test with one phone, use an emulator as phone B.

### Data safety

Google does not count data that is end-to-end encrypted so that we can't read it as
"collected". What the relay can read must be declared.

| Question | Answer |
|---|---|
| Does the app collect or share user data? | Yes (collected, not shared) |
| Encrypted in transit? | Yes |
| Can users request deletion? | Yes: "Delete family" in the app deletes all relay data; uninstalling deletes data on the phone |
| Accounts | None ("My app does not allow users to create an account"; no outside login) |
| Deletion link | The privacy policy URL (its "deleting it" section) |
| Device or other IDs | Collected, not shared; not ephemeral; optional (only with partner sync); purpose: app functionality |
| Data types collected | **Device or other IDs**: the device's public key and push token, for app functionality (sync and reminders). Optional: only when partner sync is used |
| Not collected | Personal info, health and fitness, location, photos, contacts, app activity, crash logs: the baby's records are end-to-end encrypted, and the app has no analytics |

Decided: the encrypted baby records are not declared as "Health info", relying on Google's
exemption for end-to-end encrypted data. Revisit if a reviewer asks.

## Account-level (Play Console, not per app)

- **EU trader status (DSA)**: ITER IT publishes the app as a business, so declare it as a
  trader; Play then shows the address, phone number and email on the listing. The address
  and phone number are entered in Play Console only (not kept in this public repository).
- **D-U-N-S / organisation verification**: done when creating the account.

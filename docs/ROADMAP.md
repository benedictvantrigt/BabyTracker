# Roadmap

The plan for Napchime and where it stands. Update this file when a phase or feature is
finished; `CHANGELOG.md` records what each released version contains.

## Goal

A baby tracker without self-hosting. Each phone keeps the full database (SQLite)
and works offline. The only central part is a small relay (Cloudflare Worker, one Durable
Object per family) that:

1. passes end-to-end encrypted changes between the parents' phones, and
2. sends scheduled push notifications whose content it cannot read.

The relay only sees a random family ID, ciphertext, timestamps, device public keys and push
tokens. There are no accounts: identity is a family key shared by QR code plus one signing key
per phone. The app is React Native (Expo), Android first, iOS later.

## Phases

| Phase | Scope | Status |
|---|---|---|
| 1. Local MVP | Data model; feeding, sleep and diaper entry; timers; "time since last" dashboard; local reminders | ✅ Done in 0.1.0 (plus customizable Today screen, emulator E2E tests) |
| 2. Sync | QR pairing, encrypted change log, Cloudflare relay, device removal, retention | ✅ 0.2.0 pairing, encryption and relay; 0.5.0 device removal with key rotation, retention, delete family; data import dropped |
| 3. Notifications | Scheduled pushes through the relay, iOS Notification Service Extension, Android exact alarms, awake-window and feed rules | 🟡 0.3.0: done for Android; iOS started (#5: build config, local reminders); 0.11.0: AlarmKit night alarm (#7), notification service extension and APNs from the relay (#6; on since 0.11.4) |
| 4. Extras | Record types still missing (tummy time, pumping, growth, …), NFC tags, Live Activities / Live Updates, widgets, charts, growth curves, PDF/CSV export | 🟡 Started: sleep schedule (0.4.0); 0.6.0: #29, #30, #35, tags (#12), Android widget (#16); 0.8.0: tummy time, pumping, temperature, growth (#8–#11); 0.9.0: widget settings per widget and sizes down to 1×1 (#16), age in weeks; 0.10.0: awake timer (#73), feeds without a length (#53), nap feedback (#54, #55), My days per phone (#71); 0.11.0: day sleep only (#80), dismissed Live Updates stay away (#51); 0.12.0: iPhone widget (#16); 0.13.0: Live Activities on iPhone (#49), lock-screen timer buttons (#97), partner timers start on iPhone (#98), reflux timer (#93); 0.14.0: settings grouped by shared and this phone (#103); 0.14.1: reminder switches per phone (#106); 0.15.0: coloured Live Activities with a progress bar (#112), iPhone sleep timer says until when (#110), Support card with feedback and rating (#105, tip jar to follow); 0.16.0: own sleep schedule (#126), morning awake timer without opening the app (#108), mis-tapped sleeps not kept (#89), rating on iPhone (#105); 0.17.0: night at bedtime (#136), widget tap feedback (#134), phone names (#135), iPhone awake timer at night (#125), health note (#44), 0.17.1 for TestFlight |
| 5. Hardening | Key recovery, backups, privacy statement, store submission, security review fixes | 🟡 Started: release signing with our own keys (#40), relay-proof key distribution (#41), widget receiver check (#42); 0.8.0: app bundle, Play App Signing and automatic upload to internal testing (#47, done), privacy policy page; 0.9.0: own app icon, minimal Android permissions, Play listing and declarations entered; Apple developer account, App Store Connect app and automatic TestFlight upload; 0.11.0: relay deletes unused families and stale push tokens (#59); 0.15.1: iPhone privacy manifest (#43), store screenshots from a demo week (#50), full-size iPhone icon; Play production release sent for review 2026-11-29, App Store submission with 0.15.1; relay abuse guards (rate limits, signature check before the Durable Object, storage cap, clean-up of unused families) |

Current position: phases 1–3 are done for Android (Phase 2 completed in 0.5.0). Phase 4 has
started with the age-based sleep schedule (#28, version 0.4.0); 0.6.0 added the Today
screen layout (#35), total sleep (#30), age in days (#29), tags (#12) and the Android
home-screen widget (#16, iPhone since 0.12.0); 0.7.0 adds live timers on the lock screen (#15,
not yet tested on a real iPhone) and the security fixes #40–#42 (Phase 5); 0.8.0 renames the
app to Napchime (`com.napchime.app`), adds tummy time, pumping, temperature and growth
(#8–#11) and is the first build on Google Play: internal testing since 2026-11-18. Later
releases upload to internal testing by themselves; the store listing, declarations and review
(#43–#45, #50) come before closed testing or production. 0.9.0 has the Napchime icon, asks
only for the Android permissions it needs, lets each home-screen widget choose its rows and
buttons-only mode, and shows the age in weeks; the Play listing and declarations are entered,
with screenshots still to do. 0.10.0 adds the awake timer on the lock screen (#73), feeds
without a length (#53), clearer nap feedback (#54, #55) and "My days", the days of the week
a phone shows reminders and timers (#71). 0.11.0 rings the night feed as an alarm on iOS 26+
(#7), orders the timeline by end time (#70), cleans up unused families on the relay (#59) and
brings the iOS push path (#6), which turns on once the APNs key and the extension's profile
are set up (README, App Store); it is on since 0.11.4. 0.12.0 adds the iPhone home-screen
widget (#16), whose buttons wake the app in the background to save and sync.

The server side runs in two environments, acceptance and production, each with its own
relay Worker, Firebase project and app package (README: "Environments: acceptance and
production" and "Setting up the server side").

## Design decisions to keep

- **Records** are add-only events with an ID, timestamps and a soft-delete marker. Sync sends
  the full row; the most recent edit wins (no CRDT library).
- **Reminders** are computed on the phone that logs an event and handed to the relay as
  fire time + encrypted text; a newer set replaces the old one. Each phone also schedules
  locally as a fallback when push is unavailable.
- **Android exact alarms:** ask for `SCHEDULE_EXACT_ALARM`; `USE_EXACT_ALARM` is reserved by
  Play policy for alarm-clock and calendar apps.
- **iOS** (later): a Notification Service Extension decrypts pushed reminders before they show.
  Live Activity updates by push cannot be end-to-end encrypted, so they carry only a timestamp
  and a generic label — the one deliberate exception to "the server knows nothing". Since
  0.13.0 the relay starts a partner's timer on an iPhone this way (push-to-start, #98): the
  phone that started it sends the kind (sleep or feeding) and start time in the clear.
- **Native app, not a PWA:** iOS web push needs home-screen install and offers no Live
  Activities, NFC launch or exact alarms.
- **Costs:** the relay fits the Cloudflare Workers free plan; APNs and FCM are free. Store
  fees: Apple Developer Program $99/year, Google Play $25 once. To stay on the free plan the
  relay takes at most `MAX_FAMILIES` families (400 on production), and the Relay usage
  workflow opens a `relay-usage` issue at 80% of any daily limit or of the cap. Moving to
  Workers Paid ($5/month) is the step before raising the cap much further.

## Backlog

Features to build later are GitHub issues, grouped in one milestone per phase:
[all milestones](https://github.com/benedictvantrigt/BabyTracker/milestones), [open issues](https://github.com/benedictvantrigt/BabyTracker/issues).
Close an issue with "Closes #N" in the commit or pull request that finishes it, and update the
phase table above when a milestone is done. Problems found while testing are issues labelled
[`bug`](https://github.com/benedictvantrigt/BabyTracker/labels/bug), without a milestone.

### Phase 2: Sync — [milestone](https://github.com/benedictvantrigt/BabyTracker/milestone/1) (done in 0.5.0)

- ~~#1 Import existing data from another tracker~~ (not planned)
- #2 Remove another phone from the family, with key rotation (0.5.0)
- #3 Relay data retention: delete changes all devices have received (0.5.0)
- #4 Delete family (0.5.0)

### Phase 3: Notifications (remaining) — [milestone](https://github.com/benedictvantrigt/BabyTracker/milestone/2)

- #5 iOS app build (in progress: Simulator profile and build workflow, iPhone schedules its own reminders; not yet tested on a device)
- #6 iOS Notification Service Extension to decrypt pushed reminders (0.11.0; on since 0.11.4, APNs key and profile set up 2026-11-22)
- #7 iOS night-feed alarm (time-sensitive notification with #5; AlarmKit on iOS 26+ in 0.11.0)

### Phase 4: Extras — [milestone](https://github.com/benedictvantrigt/BabyTracker/milestone/4)

Records:
- #8 Tummy time (done)
- #9 Pumping (done)
- #10 Temperature (done)
- #11 Growth measurements: weight, height, head circumference (done)
- #12 Notes and tags on entries (done)
- #13 Multiple children in one family

Other extras:
- #14 NFC tags that log an entry
- #15 Live timer on the lock screen (0.7.0: Android Live Updates, iOS Live Activities; dismissal respected, #51, 0.11.0; 0.13.0: Live Activities really show on iPhone, #49)
- #97 Wake / Sleep / Stop button on the lock-screen timer (0.13.0)
- #98 iPhone: a partner's timer starts the Live Activity by push (0.13.0)
- #93 Reflux timer after feeding (0.13.0)
- #103 Settings grouped by what is shared and what is this phone's (0.14.0)
- #106 Reminder switches per phone (0.14.1)
- #110 iPhone sleep timer says until when the baby should sleep (0.15.0)
- #112 Live Activities in the timer's colour, with a progress bar (0.15.0)
- #105 Support Napchime: feedback and rating (0.15.0; rating on iPhone in 0.16.0); tip jar still open
- #16 Home-screen widgets (Android done, with settings per widget since 0.9.0; iOS in 0.12.0, buttons wake the app in the background; 0.12.1 fixes the blank iPhone widget; 0.12.3: widgets switch at midnight, the day start and the day end)
- #17 Weekly charts
- #18 Growth curves
- #19 PDF / CSV export
- #20 Daily reset at 20:00
- #21 Roles per phone (read-only babysitter)
- #28 Age-based sleep schedule in the sleep timer (0.4.0)
- #126 Own sleep schedule: naps and bedtime set by the family (0.16.0)
- #29 Show days in the age under the baby's name (done)
- #30 Show total sleep needed per the schedule and total slept that day (done)
- #35 Today screen layout: keep turned-off cards in place, and hide their settings (done)
- #73 Awake timer on the lock screen, counting down to the next nap (0.10.0)
- #108 Morning awake timer from the day start without opening the app (0.16.0)
- #89 A sleep stopped within 30 seconds is not kept (0.16.0)
- #136 The day ends at the sleep schedule's bedtime (0.17.0)
- #125 iPhone awake timer shows "Day ended" at the day end (0.17.0)
- #134 Widget buttons show a check mark until the new status shows (0.17.0)
- #135 A name per phone in partner sync (0.17.0)
- #44 Health note with the sleep schedule (0.17.0)
- #81 Day plan: drop the "too short" texts (done)
- #71 My days: choose per phone which days it shows reminders (0.10.0)
- #80 Option to track day sleep only, not night sleep (done)

### Phase 5: Hardening — [milestone](https://github.com/benedictvantrigt/BabyTracker/milestone/5)

- #22 Recovery code
- #23 Key backup within a platform
- #24 Backups / data export for safekeeping
- #25 Privacy statement
- #26 Final package name and store submission (package `com.napchime.app` since 0.8.0; Android on internal testing; iOS: App Store Connect app and TestFlight upload from CI since 2026-11-19; Play production sent for review 2026-11-29, App Store with 0.15.1)
- #47 Android store build pipeline (done in 0.8.0: AAB, Play App Signing, target SDK 36, keyless upload to internal testing)
- #40 Sign release APKs with our own key, not the template debug keystore (done; keys set up per README)
- #41 Don't trust the relay's device list for key wrapping (done: encrypted member list, context-bound sealing, safety code)
- #59 Relay deletes inactive families (12 months) and stale push tokens (90 days) (0.11.0)
- #42 Other apps can trigger widget actions via the exported widget receiver (not exploitable: the receiver is not exported; CI guards it)

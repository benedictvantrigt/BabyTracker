# Napchime

A baby tracker without self-hosting: data lives on the phones, and partners
sync through a tiny relay that only ever sees encrypted data.

## Status: version 0.5.1 — phases 1–3 done, age-based sleep schedule (Android first)

See [docs/ROADMAP.md](docs/ROADMAP.md) for the plan and the feature backlog.

## Phase 1 — local MVP

- Feeding (breast left/right/both, bottle with ml, formula/solids), sleep (nap/night), diapers (wet/solid/colour)
- Tummy time (timer), pumping (side, ml), temperature (°C, where measured) and growth (weight, length, head circumference)
- One-tap timers: tap Left/Right to start a feed, switching sides stops the other side; Start/Stop sleep
- Today screen: running timers, time since last feed/diaper/sleep, next nap and feed, today's totals, undo
- Customizable Today screen: show, hide and reorder cards (e.g. diapers first in the newborn weeks, sleep later)
- Timeline grouped by day; tap any entry to edit or delete
- Age-based sleep schedule, or your own: planned naps and bedtime for the baby's age, time left in the
  current nap, today's plan against what was slept, and advice when the day goes off plan
- Reminders, scheduled on the phone from the log:
  - before each planned nap and bedtime, and when a nap should end (or, with the schedule
    off, when the awake window has passed)
  - feed reminder during the day (optional) and an alarm-style notification at night
  - a live timer while a sleep or breastfeeding timer runs, counting up on its own: an ongoing
    notification on Android (a Live Update in the status bar and on the lock screen from
    Android 16), a Live Activity on the iPhone lock screen and in the Dynamic Island

## Phase 2 — partner sync

- **Pairing:** Settings → Partner sync → "Share with my partner" creates the family and shows a
  QR code; the partner taps "Join your partner" (also on the welcome screen) and scans it or pastes
  the code. Invites are single use and expire after 15 minutes.
- **Encryption:** every change is encrypted on the phone with XChaCha20-Poly1305 using a family
  key that only the phones have (it travels inside the QR code). Each phone signs its requests
  with its own Ed25519 key; the relay only accepts registered phones.
- **Sync:** each change is the full row; conflicting edits settle on the most recent one.
  Phones sync shortly after a change, when the app opens and every 30 s while it is open.
- **Relay:** `relay/`, a Cloudflare Worker with one Durable Object (SQLite) per family storing
  device keys, invite hashes and the encrypted change log. It fits the Workers free plan.
- **Family:** Settings → Partner sync lists the phones. Removing one gives the others a new
  family key, wrapped for each remaining phone with X25519 on its device key, so neither the
  relay nor the removed phone can open it; the old log is dropped and the remover uploads a
  snapshot. "Delete family" wipes the family from the relay; every phone keeps its own log.
- **A relay that lies (#41):** the phones do not take the relay's word for who is in the family.
  Each phone keeps a member list that travels in the encrypted log (a `member` change, which
  only holders of the family key can write): a joining phone announces itself and trusts the
  phone that invited it (its id is in the invite code). A new family key is only accepted when
  a trusted phone wrapped it, and "Remove" only wraps the new key for trusted phones; a phone
  only the relay lists shows as "Unknown phone" with a warning. Everything sealed is bound to
  its purpose as associated data (change + family + key epoch, reminder, device name, key
  wrap + epoch + recipient), so the relay cannot replay an old wrapped key or move ciphertext
  around. Partner sync shows a safety code of the trusted phones that both parents can
  compare. Families from before 0.7 trust the relay's list once, on the first sync after the
  update.
- **Retention:** the relay deletes changes every phone has received. Inviting a phone first
  uploads a snapshot, and nothing is deleted while an invite is open.

## Phase 3 — notifications across phones

- **Reminders from the relay:** while sync is on, the phones hand the family's upcoming
  reminders (fire time + encrypted text) to the relay after every change. A Durable Object
  alarm pushes each one when due as a high-priority FCM message; the phone decrypts it and
  shows it (night feeds on the alarm channel). When either parent logs something, the set is
  replaced, so a stale reminder never fires. A set computed from an older log is ignored.
- **Partner updates in the background:** after a change the relay sends the other phones a
  data-only "sync" push; they sync in a headless task and update their running-timer
  notification. Normal priority, or high when a timer started or stopped (Android throttles
  high-priority pushes that show nothing).
- **Shared rules, per-phone choice:** awake window, feed interval, daytime hours and the
  reminder switches sync between phones; whether a phone shows nap or feed reminders stays
  per phone.
- **Fallback:** without push (no Firebase config, or offline registration) each phone
  schedules reminders itself, as in phase 1.

### Environments: acceptance and production

The server side exists twice, so changes can be tried on phones before they reach the real
family:

| | Acceptance | Production |
|---|---|---|
| Relay Worker | `babytracker-relay-acc` (`wrangler deploy --env acc`) | `babytracker-relay` (`wrangler deploy --env=""`) |
| Relay deploys | every push to `main` touching `relay/`; by hand from any branch | when a new version is released from `main`; by hand from `main` |
| Firebase project | one with Android app `com.napchime.app.acc` | one with Android app `com.napchime.app` |
| App | "Napchime (acc)", `com.napchime.app.acc` (`APP_VARIANT=acceptance`), installs next to production | "Napchime", `com.napchime.app` |
| APK | `android-latest` pre-release; the E2E tests run on this build | the versioned GitHub release |

Each relay has its own Durable Object storage and secrets, so the two never share data.

### Setting up the server side

1. **Cloudflare:** a free account, and an API token with *Account → Workers Scripts: Edit*
   and *Account → Account Settings: Read* on that account.
2. **Firebase:** two projects. In each, add the Android app with the package from the table,
   download its `google-services.json`, and under Project settings → Service accounts
   generate a private key (JSON).
3. **GitHub repository secrets:** `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`,
   `GOOGLE_SERVICES_JSON_ACC` / `_PROD` (contents of `google-services.json`) and
   `FIREBASE_SERVICE_ACCOUNT_ACC` / `_PROD` (contents of the private key; the deploy hands it
   to the relay as Worker secret `FCM_SERVICE_ACCOUNT`).
4. Run the "Deploy relay" workflow for each environment (production from `main`) and add
   the URLs it prints as repository variables `RELAY_URL_ACC` and `RELAY_URL_PROD`
   (`https://babytracker-relay[-acc].<you>.workers.dev`); app builds use them by default.

Without the Cloudflare secrets the deploy is skipped; without a Firebase secret that relay
runs without push and the app schedules reminders on the phone itself.

### Signing keys

Release APKs are signed with our own keys (`mobile/plugins/with-release-signing.js`), not the
debug key in the Expo template, which is public: anyone holding it could build an APK that
installs as an update over the app and reads its data. Each app has its own key:

| | Acceptance (`com.napchime.app.acc`) | Production (`com.napchime.app`) |
|---|---|---|
| Where the secrets live | repository secrets | secrets of the GitHub environment `production`, deployment branches: `main` only |
| Secrets | `ANDROID_KEYSTORE_ACC_BASE64`, `ANDROID_KEYSTORE_ACC_PASSWORD`, `ANDROID_KEY_ACC_ALIAS` | `ANDROID_KEYSTORE_PROD_BASE64`, `ANDROID_KEYSTORE_PROD_PASSWORD`, `ANDROID_KEY_PROD_ALIAS` |
| Without them | the APK keeps the debug key, with a warning | the release fails |
| Optional pin (repository variable) | `ANDROID_CERT_SHA256_ACC` | `ANDROID_CERT_SHA256_PROD` |

The production key stays out of the repository secrets because every branch build can read
those. To create a key (keep the file and password offline as well; a lost key means no
more updates without reinstalling):

```bash
keytool -genkeypair -v -storetype PKCS12 -keystore babytracker-prod.keystore \
  -alias babytracker -keyalg RSA -keysize 4096 -validity 10000
base64 -w0 babytracker-prod.keystore   # value of ANDROID_KEYSTORE_PROD_BASE64
keytool -list -v -keystore babytracker-prod.keystore | grep SHA256   # optional pin
```

With PKCS12 the key password is the keystore password. CI prints each APK's certificate
SHA-256 in the run summary and refuses to release a production APK signed with the debug key
or, when the pin is set, with any other key. Local release builds without
`ANDROID_KEYSTORE_PATH` keep the debug key.

Phones that installed an APK signed with the old debug key (0.6.0 and earlier) cannot update
to one with the new key: Android requires the same signature. Move them one at a time: sync,
uninstall, install the new APK, and join again from the other phone's invite; the log comes
back from that phone.

### Google Play

Every release also builds an Android App Bundle (`napchime-vX.Y.Z.aab` on the GitHub
release), which is what Google Play takes. Play uses Play App Signing: Google holds the key
that signs the app on phones, and the production key from "Signing keys" is our **upload
key**. CI checks that the bundle carries that key (and the pin, when set) and that the app
targets API 36, which Play requires.

First upload, by hand in Play Console (organisation developer account; done for 0.8.0 on
2026-11-18):

1. Create the app (name "Napchime", default language, app, free) and fill in the store
   listing and App content declarations (`docs/store-listing.md`).
2. Under Test and release → Setup → App signing, keep "Use Google-generated key". The first
   bundle uploaded registers its certificate as the upload key.
3. Upload `napchime-vX.Y.Z.aab` to the internal testing track first, then closed or
   production. Each upload needs a higher `versionCode` (`mobile/app.json`).

Later releases go up automatically. After the GitHub release, the workflow uploads the bundle
to the track named in the repository variable `PLAY_TRACK` (set to `internal`); without the
variable it skips the upload. Internal testers come from the Play email list "Internal
testers" (Internal testing → Testers). `PLAY_RELEASE_STATUS` (default `completed`) can be set to `draft`
while the app has never been published, which Play requires for releases made through the API.
If the upload fails, the GitHub release is still made; run the "Upload to Google Play"
workflow (Actions, from `main`) with the tag to upload that release's bundle again.
There is no key to store: the job exchanges its GitHub OIDC token for a short-lived token of
the service account through Workload Identity Federation. The pieces, in Google Cloud project
`com-napchime-app`:

- Service account `play-publisher@com-napchime-app.iam.gserviceaccount.com`, with no
  project roles. In Play Console (Users and permissions) it can view Napchime and release to
  testing tracks, not to production; promote a tested release to production by hand.
- Workload identity pool `github` with OIDC provider `babytracker`
  (issuer `https://token.actions.githubusercontent.com`). Its condition only accepts tokens
  from this repository (by ID, so a renamed or re-created repository doesn't match) in the
  `production` environment, which only runs from `main`.
- The pool may impersonate the service account (`roles/iam.workloadIdentityUser` for
  `attribute.repository/benedictvantrigt/BabyTracker`).

Phones that install from Play get Google's app signing key, so they update from Play only;
the APK on the GitHub release no longer installs over them.

### App Store (TestFlight)

The iPhone app follows the same path as Play: after a new version is released from `main`,
the "Release to TestFlight" workflow (`.github/workflows/ios-release.yml`) builds the production
app (`com.napchime.app`, production relay) on a macOS runner, signs it with our own
distribution certificate and uploads it to App Store Connect. It lands in TestFlight; the
internal group "Internal testers" gets each build automatically. The workflow then waits for
Apple to process the build, adds it to the external group named in the repository variable
`TESTFLIGHT_EXTERNAL_GROUP` ("External testers": family testers invited by email, no App Store
Connect access) with this version's CHANGELOG entry as "What to Test", and submits it for Beta
App Review; Apple reviews the first build of a version, later ones mostly go straight through
(`.github/scripts/testflight-distribute.sh`). Submitting to App Review for the App Store is
done by hand. The iOS build number follows `android.versionCode` (`mobile/app.config.js`), so
there is one number to raise per release. If the upload fails, the GitHub release stays; run
the workflow by hand (Actions, from `main`) with the tag, or with `main` to build the current
code. A TestFlight build needs a higher build number than the last upload of the same version.

Apple has no keyless sign-in like Workload Identity Federation, so the job uses an App Store
Connect API key with the **App Manager** role. The Developer role can upload builds but may not
add them to external groups (403); App Manager also allows editing the listing and submitting
for App Store review, which the workflow never does. The token is signed with openssl
(`.github/scripts/asc-jwt.sh`). Everything sits in the `production` environment
(main only):

| Secret / variable | What |
|---|---|
| `IOS_DIST_CERT_P12_BASE64`, `IOS_DIST_CERT_PASSWORD` | Apple Distribution certificate with its private key (`.p12`, base64) |
| `IOS_PROFILE_APP_BASE64` | App Store provisioning profile for `com.napchime.app` |
| `IOS_PROFILE_WIDGETS_BASE64` | App Store provisioning profile for `com.napchime.app.ExpoWidgetsTarget` (Live Activities) |
| `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8` | App Store Connect API key (Users and Access → Integrations, team key, App Manager role) |
| variable `IOS_TEAM_ID` (repository) | Apple team ID; without it the iOS release is skipped |
| variable `TESTFLIGHT_UPLOAD` (repository) | `true` to upload; otherwise the app is only built and signed |
| variable `TESTFLIGHT_EXTERNAL_GROUP` (repository) | External TestFlight group that gets each build (`External testers`); without it only the internal group gets builds |
| `IOS_PROFILE_NSE_BASE64` (optional) | App Store profile for `com.napchime.app.NotificationService`, the extension that decrypts pushed reminders (#6); without it the app is built without the extension and the iPhone schedules its reminders itself |

One-time setup in the developer portal: App IDs `com.napchime.app` (App Groups, Push
Notifications, Time Sensitive Notifications) and `com.napchime.app.ExpoWidgetsTarget` (App
Groups), app group `group.com.napchime.app`, an Apple Distribution certificate from our own
key, and an App Store profile per App ID (team `Z57QL9Z83W`, individual membership: the App
Store lists the developer by name; certificate and profiles set up on 2026-11-19, valid until
2027-11-19). In App Store Connect the app record "Napchime" (Apple ID 6836845283, SKU
`napchime`, English (U.S.)) and the team API key "GitHub Actions TestFlight" (App Manager role; it replaced the Developer-role key "GitHub Actions", revoked on 2026-11-19). The
certificate's private key, the `.p12` password, the profiles and the API key are kept offline
as well, like the Android keystore. A new capability means new profiles: regenerate them and
replace the two profile secrets. The certificate expires after a year.

Export compliance: the sync encrypts with standard algorithms (`@noble`), which falls under the
mass-market exemption (no documentation to file; France, which wants its own declaration, is
left out of the App Store countries). The app therefore sets `ITSAppUsesNonExemptEncryption`
to `false` (`ios.config.usesNonExemptEncryption`), so builds need no compliance question per
upload. `true` would make App Store Connect demand a compliance code from approved
documentation and refuse the upload (error 90592).

**Reminders by push on iPhone (#6).** The relay sends iPhone pushes straight to APNs with a
token-based APNs auth key; a notification service extension decrypts each reminder with the
family key, which the app keeps in the App Group keychain. Two pieces turn it on:

1. Developer portal → Keys: create a key with "Apple Push Notifications service (APNs)"
   (Sandbox & Production). Add the `.p8` contents as repository secret `APNS_KEY_P8` and its
   key ID as `APNS_KEY_ID`; the "Deploy relay" workflow hands them, with `IOS_TEAM_ID`, to both
   relays as Worker secrets (run it once by hand for production, from `main`).
2. Developer portal → Identifiers: App ID `com.napchime.app.NotificationService` with App
   Groups (`group.com.napchime.app`); then an App Store profile for it, added as secret
   `IOS_PROFILE_NSE_BASE64` in the `production` environment.

Until both are there the iPhone sends the relay no push token and schedules its reminders
itself. Both were set up on 2026-11-22 (key "Napchime relay", ID `Z4RYAXZ2V7`; profile
"Napchime Notification Service App Store", expires 2027-11-19); the `.p8` is kept offline. The simulator build always compiles the extension.

Xcode: the runner's Xcode builds with the iOS 26 SDK; from April 2027 Apple requires the iOS 27
SDK (Xcode 27) for uploads.

CI checks the `.ipa` before upload (`.github/scripts/verify-ipa.sh`): every bundle signed for
distribution, production push, no debugging entitlement.

## Versions and branches

- `main` is the released line; work happens on short-lived branches merged into `main` by
  pull request. The acceptance relay deploys from `main` (or by hand from a branch); the
  production relay only from `main`.
- Versions follow [Semantic Versioning](https://semver.org/). `mobile/app.json` holds the
  version (`expo.version`) and the Android `versionCode`, which goes up by one per release so a
  new APK installs over the old one. `CHANGELOG.md` lists what each version changed.
- To release: raise both numbers, add the CHANGELOG entry and merge to `main`. When all tests
  pass on `main` and that version has no release yet, the workflow deploys the production
  relay, builds the production APK and creates tag and GitHub release `v0.4.0` with it.
- `android-latest` stays a pre-release with the newest passing acceptance build of any
  branch, for testing.

## About the sleep schedule

The age-based sleep schedule (`mobile/src/domain/sleep-schedule.ts`) is an example day
rhythm per age, put together by the developer from parenting guides. Every baby is
different: in Settings you can make your own schedule instead, starting from the one for the
baby's age. This is general guidance, not medical advice; ask your doctor or nurse if you
have concerns.

## Layout

```
mobile/                Expo (React Native) app
  src/app/             screens (Expo Router)
  src/domain/          pure logic: types, summaries, reminder rules (unit tested)
  src/db/              SQLite schema, migrations and repository (tested against Node's SQLite)
  src/notifications/   channels (Android), permissions, scheduling, refresh after changes
  src/background/      headless task for pushes from the relay (reminders, sync nudges)
  src/sync/            encryption, invite codes, relay client, sync engine, React provider
  e2e/                 emulator test runner, sync integration test, simulated partner phone
relay/                 Cloudflare Worker + Durable Object relay
```

## Run it

```bash
cd mobile
npm install
npm test            # unit tests
npm run test:sync   # simulated phones syncing through a local relay, push via a fake FCM
npm run typecheck
npm run lint
```

On a phone:

- **Quick look:** `npx expo start`, then scan the QR code with Expo Go. Exact-alarm permission
  is not available inside Expo Go.
- **Installable APK:** `npx eas-cli@latest build -p android --profile preview` (free Expo account),
  or `npx expo run:android` with Android Studio installed.

On an iPhone (work in progress, #5): the iPhone schedules its reminders itself, because pushes
from the relay only reach Android so far (#6). Night feeds use a time-sensitive notification,
which can break through a Focus when allowed in the iPhone settings. Running timers show as a
Live Activity (`expo-widgets`); if Live Activities are switched off for the app, as a plain
notification. A partner's timer appears when the app is opened, not by push (#6).
The home-screen widget (#16, small, medium and large; "Edit Widget" picks its rows) shows the
latest entries with live timers. Sleep, Wet and Solid work with the app closed: the tap runs
in the app's process and wakes it briefly to save and sync (`mobile/scripts/patch-expo-widgets.js`
patches `expo-widgets` for that after `npm install`); Feed opens the feeding screen.

- **Simulator:** `npx eas-cli@latest build -p ios --profile simulator` (free Expo account), or
  the "iOS build" workflow (runs on every push that changes the app, or by hand from the
  Actions tab), which uploads the Simulator app as
  `babytracker-ios-simulator`. Neither needs an Apple account; installing needs a Mac with Xcode.
  The workflow also runs the Maestro flows on an iPhone Simulator (partner sync against a local
  relay included) and publishes the summary and screenshots to the `e2e-results-ios` branch;
  Android-only checks (alarms, ongoing notifications) are left out there.
- **iPhone:** `npx eas-cli@latest build -p ios --profile preview` needs the Apple Developer
  Program ($99/year) and the iPhone registered with `npx eas-cli@latest device:create`.

## Automated Android tests

Every push that touches `mobile/` runs `.github/workflows/android-e2e.yml`:

1. typecheck, lint and unit tests;
2. builds a release APK and runs the Maestro flows in `mobile/.maestro/` on an Android emulator;
3. checks that the app registered its reminder alarms and the ongoing timer notification;
   then joins a family created by a simulated partner phone and checks both directions sync;
4. pushes a summary, screenshots and logs to the `e2e-results` branch;
5. when everything passes, publishes the acceptance APK as the `android-latest` pre-release
   (open the release on the phone, download `babytracker.apk`, install).

## License

[Functional Source License 1.1, Apache 2.0 future license](LICENSE.md) (FSL-1.1-ALv2):
you may use, change and share the code for any purpose except a competing commercial
product or service. Each version becomes available under the Apache License 2.0 two years
after it is published. `mobile/LICENSE-expo-template` is the MIT license of the Expo
template the app started from.

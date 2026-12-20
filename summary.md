# iOS Simulator E2E results

## Checks

| Check | Result |
|---|---|
| Maestro flows | FAIL |
| Partner phone received the app's diaper | PASS |
| Two phones in the family | PASS |

## Flows

| Flow | Result | Failure |
|---|---|---|
| Onboarding shows the default dashboard and the sleep plan | PASS |  |
| Breast feeding timers switch sides, bottle feed with amount | PASS |  |
| One-tap diapers with undo | FAIL | Assertion is false: "Welcome" is visible |
| Timeline lists entries; edit and delete | PASS |  |
| Turn off, reorder and reset dashboard cards | PASS |  |
| Sleep timer, and leaves reminders scheduled for the alarm check | FAIL | Assertion is false: "0:(3[2-9]|[45][0-9])" is visible |
| Join a partner's family and sync both ways | PASS |  |
| Tummy time timer, temperature and growth | PASS |  |

## Screenshots

- screenshots/99-final-state.png

Commit: 4a7828b1b5ed02bdf0a6a3ed9d07eea0d74e18e9
Run: https://github.com/benedictvantrigt/BabyTracker/actions/runs/50606257488

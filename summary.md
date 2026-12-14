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
| One-tap diapers with undo | PASS |  |
| Timeline lists entries; edit and delete | PASS |  |
| Turn off, reorder and reset dashboard cards | PASS |  |
| Sleep timer, and leaves reminders scheduled for the alarm check | FAIL | Assertion is false: "0:(3[2-9]|[45][0-9])" is visible |
| Tummy time timer, temperature and growth | PASS |  |

## Screenshots

- screenshots/99-final-state.png

Commit: 6da81c6ef3a5d96f2ed8eeec4d37fa7a5b040163
Run: https://github.com/benedictvantrigt/BabyTracker/actions/runs/49399665242

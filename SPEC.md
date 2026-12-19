# OJT Companion — Project Specification

## 1. Overview
- **Goal**: 100% offline-first + weak-signal hybrid 90-day OJT companion app for a social worker with zero or unstable 1-bar signal (`2027-01-07` to `2027-04-07`).
- **Distribution**: Single private sideloaded Android APK via EAS Build (`arm64-v8a`) with one-time `Me / Her` PIN switch.
- **Visual Direction**: Warm, cozy cream/blush/dusty-rose palette (`#FFF8F5` background).

## 2. Strict File Ownership
| Agent | Owned Paths |
|---|---|
| Lead | `SPEC.md` |
| EngineAgent | `app.json`, `eas.json`, `.env.example`, `data/*`, `lib/*` |
| UIAgent | `app/*`, `components/*` |
| Checker | Read-only audit + shell verification checks |

## 3. Locked Stack
- Expo SDK 58 (TypeScript) + `expo-router`
- `expo-sqlite` (local DB: outbox queue, non-repeating `usedIds`, cached live canvas, settings)
- `expo-file-system`, `expo-image-picker`, `expo-image-manipulator`
- `expo-audio` (bundled `.m4a` playback; call `seekTo(0)` on replay)
- `expo-notifications` (rolling 14-day exact alarms)
- `expo-haptics` (lub-dub heartbeat presence mode)
- `react-native-svg`, `react-native-gesture-handler` (batched vector doodle canvas)
- `@react-native-community/netinfo`, `expo-background-task`, `expo-task-manager`
- `firebase` (Realtime Database ONLY — free Spark plan, no Cloud Storage/Functions)
- **Forbidden**: Telegram, `expo-av`, `expo-background-fetch`.

## 4. Architecture Contracts (M2–M4)
- **Daily Slots (local time, `YYYY-MM-DD` + `HH:mm`, never UTC `Z`)**:
  - `morning` (`06:30`), `lunch` (`12:00`), `night` (`20:30`).
- **Content Priority**:
  1. Live note override from Firebase (`/room/liveNotes/{date}/{slot}`)
  2. Pinned special dates (`01-07` Day 1, `01-28`/`02-28`/`03-28` Monthsaries, `02-14` Valentine's)
  3. Non-repeating card deck locked per date in SQLite.
- **Rolling Alarms**: Max ~42 queued notifications (14 days x 3 slots) + Day-13 keep-alive top-up. Synced on cold start, `AppState` active, and notification tap deep-link to `/message/[id]`.
- **Android Permissions**: `POST_NOTIFICATIONS`, `SCHEDULE_EXACT_ALARM`, `USE_EXACT_ALARM`.
- **Firebase RTDB Paths**:
  - `/room/canvas/latest` — single batched doodle JSON packet (~2–5 KB, normalized 0.0–1.0 strokes)
  - `/room/nudges/latest` — ~200-byte heart nudge
  - `/room/liveNotes/{date}/{slot}` — Me-to-Her live note override
  - `/room/journalMeta/{id}` — ~0.5 KB text metadata (Lane 1)
  - `/room/journalPhotos/{id}` — Base64 JPEG 720px @ 0.60 (~60–90 KB) (Lane 2)
- **Two-Lane Outbox & Weak-Signal Policy**:
  - Always flush Lane 1 (`nudges`, `doodles`, `journalMeta`) before Lane 2 (`journalPhotos`).
  - Hard timeouts: 20s (Lane 1), 60s (Lane 2) via `Promise.race`/`AbortController`.
  - Max 1 automatic retry after 8s (battery-safe, no tight loops).
  - Atomic SQLite flags (`metaSynced`, `photoSynced`) for mid-drop resume with zero duplicates.
  - Permanent photo storage under `documentDirectory/journal_photos/`. Optional "Wait for Wi-Fi for photos" toggle.
  - No "Sync Now" button; hands-free sync via NetInfo reconnect, `AppState` active, pull-to-refresh, and `expo-background-task`.
- **Hidden Diagnostics Modal**: 7 taps on countdown header. Shows permission status, exact alarm status, queued alarm count, next fire time, pending SQLite outbox count, 1-min Airplane Mode test alert, dev date override (OFF by default).

## 5. Milestones
| Milestone | Scope | Status |
|---|---|---|
| M1 | Scaffold Expo TS, install locked packages, `app.json`, `eas.json`, `.env.example`, `SPEC.md` | PASS |
| M2 | `lib/db.ts`, `data/*.json`, `lib/messageEngine.ts`, `lib/mediaRegistry.ts`, `lib/notificationScheduler.ts` | PENDING |
| M3 | `lib/firebase.ts`, `lib/journalMedia.ts`, `lib/outboxSync.ts`, `lib/backgroundSync.ts` | PENDING |
| M4 | `app/_layout.tsx`, Her/Me tabs, `app/message/[id].tsx`, `components/VoiceNotePlayer.tsx`, Diagnostics modal | PENDING |
| M5 | Full `npx tsc --noEmit`, parity check, zero-deprecated audit, EAS build + weak-signal test commands | PENDING |

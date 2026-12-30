# Rent Manager Pro

Tenants, rent, receipts and reminders, for Android and any browser. Works offline.

## Install on Android
1. Copy `dist/RentManager-4.0.apk` to the phone and tap it.
2. If Android asks, allow installing from that app (Files, Drive or WhatsApp).
3. Open **Rent Manager** and choose a username and password. There is no password reset.
4. Allow notifications to get rent reminders.

**Bringing your records over:** the Android app keeps its own copy. In the old app or website, save a backup file.
In the new app, tap **Restore a backup** and pick that file.

If reminders stop on a Xiaomi, Oppo, Vivo, Realme or OnePlus phone, set the app's battery use to *Unrestricted* and allow auto-start.

## Your data
- Records stay on the device. Removing the app or clearing its data deletes them, so save backups regularly.
- The login is a screen lock. It does not encrypt the records.
- Backup files hold tenants' personal details, including Aadhaar numbers. Never put them in this repository.
- Google Drive sync is optional: follow **Settings > Google Drive sync** and use `Code.gs`. If you deployed an older script, replace it.

## For development
| File | What it does |
| --- | --- |
| `core.js` | Rules for dues, receipts, sync and backups. Tested by `tests/core.test.js` |
| `app.js`, `index.html`, `styles.css` | The screens |
| `sw.js`, `manifest.json` | Offline use and install from a browser |
| `android/` | Android app that bundles the same web files and adds reminders, printing and file saving |

```
node --test
cd android && gradlew testDebugUnitTest assembleRelease
```
Raise `versionCode` in `android/app/build.gradle.kts` for each release. `android/signing/` holds the signing key and is not in git.
Keep a private copy: without it, updates cannot be installed over the existing app.

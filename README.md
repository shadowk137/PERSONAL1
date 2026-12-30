# Rent Manager Pro

Tenants, rent, receipts and reminders, for Android and any browser. Works offline.

## Install on Android
1. Copy `dist/RentManager-5.0.apk` to the phone and tap it.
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
- Google Drive sharing between two phones is optional: see below.
- A month that is not paid in full stays on the tenant’s page as a backlog under its own month and year until it is collected or written off.
- Rental agreements are PDF files of up to 10 MB each. They are kept on the phone, in Google Drive when connected, and inside backups.

## For development
| File | What it does |
| --- | --- |
| `drive.js` | Google sign-in and the Google Drive files |
| `tests/two-phones.js` | Try two phones side by side with a pretend Google Drive: `node tests/two-phones.js` |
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

## Connecting Google Drive

Do steps 1 to 5 once, signed in at [console.cloud.google.com](https://console.cloud.google.com) with the Gmail account that will hold the records.

1. Create a project named `Rent Manager Pro`.
2. Open **APIs & Services > Library**, find **Google Drive API** and turn it on.
3. Open **Google Auth Platform** and choose **Get started**. Give the app name and your email, and choose **External** as the audience.
4. Under **Audience**, choose **Publish app** so it says **In production**. While it says **Testing**, Google signs the phones out every 7 days.
5. Under **Clients**, choose **Create client**, then the type **TVs and Limited Input devices**. Copy the **client ID** and **client secret**. Keep the secret out of GitHub and public messages.
6. On each phone: **Settings > Google Drive**, paste both, and tap **Connect Google Drive**. It shows a code.
7. The account owner opens [google.com/device](https://www.google.com/device), signs in with that Gmail account and enters the code. The second person never needs the password.

The records appear in Drive in a folder named `Rent Manager Pro`. Do not share that folder, or edit the files in it. The app can only reach files it made itself, not anything else in the account. While it is open it checks for changes every 3 seconds. A closed app catches up when it is opened. Google signs a phone out if the app is not used for six months.

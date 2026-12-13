# SNU Hide & Seek — full feature list and setup notes

A phone web app for campus-wide hide and seek at Shiv Nadar University.

- **Pings show exact spots.** Every few minutes a ping puts every hider's exact position on everyone's map, with their name. It pulses for 10 seconds, then stays as a faded "last seen" mark until the next ping. Between pings, seekers can't see hiders, but each pinged hider gets a live arrow showing which way they're moving (direction only, never position). At each ping, hiders also see the seekers glow red on their map for 2 seconds. Both can be switched off by the host.
- **Hiders** can see how many are left and where their teammates are (host setting), and get a catch code to show when they're found.
- **Shrinking zone (like Free Fire / ShadowHunt):** a blue circle starts around the play area and shrinks to 75% every 10 minutes (host can pick 5, 10, 15 or off), never below 80 m. Each shrink closes in over one minute, and a dashed circle shows the next zone. Works with the circle, the whole campus, or a drawn area.
- Stay outside the zone or the play area too long, or switch off location, and you're out.
- The host sets the rules: a circle (default 500 m), the whole campus or a drawn area, how often the zone shrinks, head start, game length, ping interval, chat, and Classic or Infection mode.
- **Siren on pings:** at every ping each hider's phone plays the Arcade alarm, unless a seeker is very close (it then stays silent, with no message). Host can switch it off. Hiders should keep their volume up.
- **Hiders never see seekers.** No seeker positions or hints are ever shown to hiders.
- **Chat:** tap a quick reply or type your own. Team only, or team plus an Everyone chat.
- **Seeker walkie-talkie:** seekers hold Talk to send up to 8 seconds of voice to the other seekers. Hiders can't receive it (the database rules block them), but it plays out loud, so a hider standing nearby might hear it. Clips delete themselves after a minute.
- **Reviews:** after each game players can rate it. The public review wall (`reviews.html`) shows stars and words only. The review box tells players that the creator can see who wrote each one, and your stats page shows the names.
- **Default rules:** 500 m circle with a zone that shrinks every 10 min, 1 min head start, 30 min game, ping every 2 min, classic mode, 30 s allowed outside, chat on. Dark theme by default.
- **GPS:** positions are smoothed to cut jitter, glitchy fixes are ignored, and the app warns when a phone is only sharing an approximate location (with steps to turn on precise location). A real game always starts on real GPS, never the practice position.
- **Practice with bots** works on one phone with no setup. Tap the map to walk.

The map is drawn from OpenStreetMap data for SNU (© OpenStreetMap contributors).

## Files

| File | What it does |
| --- | --- |
| `index.html`, `css/app.css` | The page and its look |
| `js/app.js` | Screens: home, lobby, game, results |
| `js/game.js` | Game rules: phases, pings, out of bounds, catching, ending |
| `js/map.js` | The campus map (pan, pinch-zoom, tap) |
| `js/campus.js` | **Zones**. Rename or regroup buildings here |
| `js/campus-data.js` | Campus shapes from OpenStreetMap |
| `js/store.js` | Sync. Firebase online, or this device only for practice |
| `js/bots.js` | Practice bots |
| `js/audio.js` | The ping siren sound (Arcade alarm) |
| `js/walkie.js` | Seeker walkie-talkie: records, squeezes and plays voice clips |
| `js/review.js`, `reviews.html`, `js/wall.js`, `css/wall.css` | Reviews and the public review wall |
| `js/track.js` | Anonymous counts for your stats page |
| `stats.html`, `js/stats.js`, `css/stats.css` | Your private stats page |
| `js/config.js` | **Paste your Firebase config here.** Also `MADE_BY`, the credit line |
| `database.rules.json` | Server-side security rules |
| `firebase.json`, `.firebaserc`, `deploy.bat` | Hosting and deploy |

## How it works without a game server

Firebase Realtime Database is the server. Every phone runs the same clock, synced to Firebase server time. The host's phone does the referee jobs: ending the game and knocking out players whose location goes silent.

The security rules in `database.rules.json` make it fair:

- Seekers **cannot read hiders' locations**. Only the ping counts are visible to them.
- A catch only counts if the 4-digit code matches the hider's secret. The server checks it, and seekers can never read the secret.
- Only the host can change rules, and only before the game starts.

## Set up online play (once)

**Already done for you.** The Firebase project `snu-hide-and-seek` is created, anonymous sign-in is on, the database is in Singapore with the rules published, and `js/config.js` is filled in. The steps below are only needed if you ever make a new project.

1. Go to <https://console.firebase.google.com> and create a project. Turn off Google Analytics; you don't need it.
2. **Build → Authentication → Get started → Anonymous → Enable.**
3. **Build → Realtime Database → Create database.** Pick Singapore (`asia-southeast1`) as the location and start in **locked mode**.
4. Open the **Rules** tab, paste everything from `database.rules.json`, and click **Publish**.
5. **Project settings → Your apps → Web (`</>`)**. Register an app and copy the `firebaseConfig` object into `js/config.js`:

   ```js
   export const FIREBASE_CONFIG = {
     apiKey: '…',
     authDomain: '…',
     databaseURL: 'https://…asia-southeast1.firebasedatabase.app',
     projectId: '…',
     appId: '…',
   };
   ```

   The `databaseURL` line is required.
6. Put your project ID in `.firebaserc`.

## Put it online

Phones need an `https://` link for GPS to work.

**Option A, Firebase Hosting:** install Node.js LTS from <https://nodejs.org>, then double-click `deploy.bat`. It logs you in to Firebase and uploads the site to **https://snu-hide-and-seek.web.app**. Run it again whenever you change something.

**Option B, no installs:** go to <https://app.netlify.com/drop> and drag this whole folder onto the page.

## Only SNU accounts (optional)

In `js/config.js` set `AUTH_MODE = 'google'`. In Firebase, enable **Authentication → Google**. To enforce it on the server as well, replace every `auth != null` in the rules with:

```
auth != null && auth.token.email.matches(/.*@snu[.]edu[.]in$/)
```

## Your private stats page

Open **https://snu-hide-and-seek.web.app/stats.html** and sign in with YOUR_ADMIN_EMAIL@example.com. Nobody else can see the numbers: the database rules only let that account read them, even if someone finds the page.

It shows every review with the player's name (and lets you hide one from the public wall), players online right now, live games, players today, the most players at once, weekly growth, how many new people came from invite links, how many came back, invites shared, daily charts, phone types and recent games. Only anonymous counts are stored, never names or locations.

More numbers live in the Firebase console: Authentication → Users (every player), Realtime Database → Usage (connections right now and the peak), and Hosting (website downloads).

## Things to know before a real game

- **Keep the game open with the screen on.** Phone browsers stop sharing location when the screen locks. The app asks the phone to stay awake, and the host can set how long a silent player gets before they're out.
- GPS is often off by 10–50 m, more inside buildings. Zones and the out-of-bounds grace period are built around that.
- Construction sites show in olive stripes. Agree on off-limits places before you start: labs, rooftops, classes in session, other hostels.
- The free Firebase plan allows 100 phones connected at once. That's plenty for campus games.

## Try it on a laptop

Double-click **`play-on-laptop.bat`**. It starts a small local server (with Python or Node.js, whichever you have) and opens the game in your browser. Keep the black window it opens running while you play.

Opening `index.html` directly doesn't work, because browsers block this kind of app when it's opened as a file.

To test with two players on one laptop, use a normal window and a private/incognito window.

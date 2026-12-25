# RAW Viewer

Sort CR2, NEF and ARW photos from a shared Google Drive folder in the browser, then download only the raws you picked. It never changes anything in Drive.

## Google sign-in setup

With `GOOGLE_CLIENT_ID` set, every visitor signs in and photos are read as them. Without it, the app uses `DRIVE_API_KEY` and only opens "Anyone with the link" folders.

1. In https://console.cloud.google.com, select your project and make sure **Google Drive API** is enabled.
2. Open https://console.cloud.google.com/auth/overview and click **Get started**. Enter an app name and your email, and choose **External**.
3. Under **Data Access**, add the scope `https://www.googleapis.com/auth/drive.readonly`.
4. Under **Audience**, leave the app in **Testing** for now and add your own Gmail address as a **Test user**. Opening it to everyone comes after the app is online (see below).
5. Under **Clients**, create a client of type **Web application**. Add these **Authorized JavaScript origins**: `http://localhost` and `http://localhost:3000`. Once the app is online, also add `https://YOUR-APP.onrender.com`.
6. Copy the **Client ID** (it ends in `.apps.googleusercontent.com`) into `.env` as `GOOGLE_CLIENT_ID=...`. The client secret is not needed.

Reading Drive is a restricted permission. Until Google verifies the app, visitors see an "unverified app" warning and at most 100 people in total can sign in, even when it is published. Verification for this permission can include a security review.

The sign-in is kept in the visitor's browser tab and sent to this server only with each request. The server never stores it.

## Put it online (free)

1. Put this `raw-viewer` folder in its own GitHub repository. `.env` is left out on purpose.
2. On https://render.com choose New > Blueprint, select the repository, and paste `GOOGLE_CLIENT_ID` when asked. The other values can stay empty for now.
3. Add the Render address to the Authorized JavaScript origins (step 5 above).

### Let anyone sign in

Google asks for a homepage and a privacy policy first, so do this once the app is online.

1. In Render, set `CONTACT_EMAIL` to an address people may write to. It is shown publicly on the privacy page.
2. Read `/privacy` on your site and make sure you agree with it. It is your policy.
3. Open https://console.cloud.google.com/auth/branding. Set the homepage to `https://YOUR-APP.onrender.com`, the privacy policy to `https://YOUR-APP.onrender.com/privacy`, and add `YOUR-APP.onrender.com` under Authorized domains. Save.
4. Open https://console.cloud.google.com/auth/audience and click **Publish app**.

A free Render service sleeps when unused, so the first visit after a break is slow.

To run without sign-in, set `DRIVE_API_KEY` instead (an API key allowed to use only the Google Drive API). An optional second key, `BROWSER_API_KEY`, limited to your website address, lets raws download straight from Google instead of through Render.

## Use
With sign-in, open any folder your Google account can view. Without it, the folder must be shared as "Anyone with the link".

| Key | Action |
|---|---|
| Left / Right / Space | Previous / next |
| C | Pick or unpick |
| A | Auto exposure on or off |
| D | Download the photo on screen (original raw) |
| [ / ] | Rotate left / right (view only, the raw is not changed) |
| + / - | Brighter / darker |
| F | Full screen |
| Home / End | First / last |

Picks are remembered in the browser. Picked photos download as ZIP files of up to 50 photos, with subfolders and names kept. Chrome and Edge can also save straight into a folder, which can resume after a stop.

If Google says it is seeing automated queries, the app stops asking for photos for 15 minutes and says so.

Two files with the same name in the same folder are saved as `NAME.NEF` and `NAME (2).NEF`. Characters Windows does not allow become `_`.

## Run on this PC with real Drive
Put `GOOGLE_CLIENT_ID=your client ID` or `DRIVE_API_KEY=your key` in a file named `.env` in this folder, run `npm start`, and open http://localhost:3000.

## Development
`npm test` runs the tests. `node test/demo.js "D:/some/folder"` runs the app with a fake Drive (real Drive links do not work there), using the ARW files in that folder. Open the link `https://drive.google.com/drive/folders/rootfolder01`.

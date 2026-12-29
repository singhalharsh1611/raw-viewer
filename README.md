# RAW Viewer

Sort CR2, NEF and ARW photos from a Google Drive folder in the browser, then download only the raws you picked. It never changes anything in Drive.

It is a plain website with no server: each visitor signs in with Google, and photos go straight from Google to their browser.

## Use
Open any folder your Google account can view.

| Key | Action |
|---|---|
| Left / Right / Space | Previous / next |
| C | Pick or unpick |
| A | Auto exposure on or off (JPG and PNG have their own setting, off by default) |
| D | Download the photo on screen (original raw) |
| [ / ] | Rotate left / right (view only, the raw is not changed) |
| S | Hide / show the folder list |
| Z / X / 0 | Zoom in / zoom out / fit. The mouse wheel, double-click and dragging also work |
| + / - | Brighter / darker |
| F | Full screen |
| G | Grid view. Arrow keys, Page Up and Page Down move, Enter or double-click opens the photo, Z / X / 0 or Ctrl + mouse wheel change the thumbnail size, A turns auto exposure on or off for every photo in the grid |
| Home / End | First / last |

Picks are remembered in the browser, separately for each web address. Picked photos download as ZIP files of up to 50 photos, with subfolders and names kept. Chrome and Edge can also save straight into a folder.

**Sharing picks:** Export picks saves a small file. A teammate who can open the same Drive folder uses Import picks to see them, and can add them to their own or replace theirs.

## Google sign-in setup

1. In https://console.cloud.google.com, select your project and enable **Google Drive API**.
2. Under https://console.cloud.google.com/auth/overview, set an app name and email, and choose **External**.
3. Under **Data Access**, add the scope `https://www.googleapis.com/auth/drive.readonly`.
4. Under **Clients**, create a **Web application** client. Add these **Authorized JavaScript origins**: `http://localhost`, `http://localhost:3000` and your website address.
   Add your website address with a `/` at the end, such as `https://example.vercel.app/`, under **Authorized redirect URIs**. It is used when a browser blocks the sign-in pop-up.
5. Put the **Client ID** in `public/config.json`. It is not a secret: every visitor's browser receives it. Never put a client secret or API key there.
6. Under **Audience**, add test users. To allow everyone, first put the site online, fill in the homepage and `/privacy` address under **Branding**, then click **Publish app**.

Reading Drive is a restricted permission. Until Google verifies the app, visitors see an "unverified app" warning and at most 100 people in total can sign in.

## Put it online with Vercel (free)

1. In https://vercel.com/new import this GitHub repository. Leave every setting as it is, because `vercel.json` has them, and click **Deploy**.
2. Add the project's `https://....vercel.app` address to the Authorized JavaScript origins. Always use that main address, because sign-in does not work on Vercel's per-deployment addresses.

Photos never pass through Vercel, so its free limits only cover loading the app itself (under 100 KB). `render.yaml` does the same job on Render.

Visits are counted with Vercel Web Analytics (turn it on under **Analytics** in the Vercel project). `public/analytics.js` removes the Drive folder from the address before anything is sent.

## Development

`npm install`, then `npm start` runs it on http://localhost:3000. `npm test` runs the tests. After changing a script or style, run `npm run stamp` so browsers fetch the new version. `node test/demo.js "D:/some/folder"` uses a fake Drive with the ARW files in that folder.

## OneDrive links

Work and college OneDrive folders shared with "Anyone with the link" open without a sign-in. `api/onedrive.js` (a Vercel function) exchanges the link for a temporary visitor key. Previews and originals then go straight from Microsoft to the browser. This uses the same requests as OneDrive's own web page, not a documented API, so Microsoft can change it at any time.

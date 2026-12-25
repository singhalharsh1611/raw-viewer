# RAW Viewer

Sort CR2, NEF and ARW photos from a Google Drive folder in the browser, then download only the raws you picked. It never changes anything in Drive.

It is a plain website with no server: each visitor signs in with Google, and photos go straight from Google to their browser.

## Use
Open any folder your Google account can view.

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

Picks are remembered in the browser, separately for each web address. Picked photos download as ZIP files of up to 50 photos, with subfolders and names kept. Chrome and Edge can also save straight into a folder.

**Sharing picks:** Export picks saves a small file. A teammate who can open the same Drive folder uses Import picks to see them, and can add them to their own or replace theirs.

## Google sign-in setup

1. In https://console.cloud.google.com, select your project and enable **Google Drive API**.
2. Under https://console.cloud.google.com/auth/overview, set an app name and email, and choose **External**.
3. Under **Data Access**, add the scope `https://www.googleapis.com/auth/drive.readonly`.
4. Under **Clients**, create a **Web application** client. Add these **Authorized JavaScript origins**: `http://localhost`, `http://localhost:3000` and your website address.
5. Put the **Client ID** in `public/config.json`. It is not a secret: every visitor's browser receives it. Never put a client secret or API key there.
6. Under **Audience**, add test users. To allow everyone, first put the site online, fill in the homepage and `/privacy` address under **Branding**, then click **Publish app**.

Reading Drive is a restricted permission. Until Google verifies the app, visitors see an "unverified app" warning and at most 100 people in total can sign in.

## Put it online with Cloudflare Pages (free)

1. In https://dash.cloudflare.com open Workers & Pages, create a **Pages** project and connect this GitHub repository.
2. Leave the build command empty and set the build output directory to `public`.
3. Deploy, then add the `https://....pages.dev` address to the Authorized JavaScript origins.

## Development

`npm install`, then `npm start` runs it on http://localhost:3000. `npm test` runs the tests. `node test/demo.js "D:/some/folder"` uses a fake Drive with the ARW files in that folder.

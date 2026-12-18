# Shared Stack links

"Share my Stack" shares only a link, so Copy puts only a link on the clipboard.

| | Today | With the website set up |
|---|---|---|
| Link | `suppro://people/<id>` | `https://www.suppro.co.uk/people/<id>` |
| SUPPRO installed | Opens the Stack. Browsers ask first | Opens the Stack |
| SUPPRO not installed | Nothing opens | A page explaining the link, with a way to get the app |
| Tappable in messages | Often not, because it isn't a web address | Yes |

Both open the same screen, with the same rules: sign-in, the public or private setting, blocks, and one free Stack view a month. The id is random and is not the account id. Opened while signed out, the link continues after sign-in.

The app already understands both kinds. It shares the web address only when `EXPO_PUBLIC_STACK_LINK_ORIGIN` is set at build time.

## What has to be set up outside this repo

Do these in order. Nothing here has been done.

1. **Website (Vercel).** Host these files on `www.suppro.co.uk`. It must be `www`: `suppro.co.uk` redirects there, and neither Apple nor Google follows a redirect for the first two files.

   | File | Address | Served as |
   |---|---|---|
   | [apple-app-site-association](stack-links/apple-app-site-association) | `/.well-known/apple-app-site-association` | `application/json` |
   | [assetlinks.json](stack-links/assetlinks.json) | `/.well-known/assetlinks.json` | `application/json` |
   | [people.html](stack-links/people.html) | every `/people/<id>` | `text/html` |

   Both `.well-known` addresses returned 404 on 17 December 2026.
2. **Google Play.** Copy the SHA-256 fingerprint from Play Console (App integrity, App signing) into `assetlinks.json`.
3. **Apple Developer.** Turn on Associated Domains for `com.rhami.suppro`, and let EAS refresh the provisioning profile.
4. **`app.json`.** Add the two blocks below. They need a new build, not an update.

   ```json
   "ios": { "associatedDomains": ["applinks:www.suppro.co.uk"] },
   "android": {
     "intentFilters": [{
       "action": "VIEW",
       "autoVerify": true,
       "data": [{ "scheme": "https", "host": "www.suppro.co.uk", "pathPrefix": "/people/" }],
       "category": ["BROWSABLE", "DEFAULT"]
     }]
   }
   ```

   They are left out of `app.json` for now, because a build fails to sign if step 3 hasn't been done.
5. **Build setting.** Set `EXPO_PUBLIC_STACK_LINK_ORIGIN=https://www.suppro.co.uk` for that build. Versions already installed open the web page, and its button opens the app.
6. **Check** on TestFlight and Android internal testing: the link from Messages and WhatsApp, with and without SUPPRO installed, and after making the Stack private.

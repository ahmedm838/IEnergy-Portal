# iEnergy Portal — desktop app

A Windows app (one icon) that opens the live portal, https://portal.ienergyegypt.com,
in its own window. Everything — pages, forms, printing, PDFs, uploads, downloads,
roles — comes from the live site, so deploying the portal updates the app too.

- Login is remembered between runs (Portal menu → "Sign out of the app" clears it).
- Links to WhatsApp, e-mail and other sites open in the computer's own apps.
- Press **Alt** for the menu: Home (Ctrl+H), Back (Alt+←), Reload (F5), Print (Ctrl+P), zoom.

## Build

GitHub Actions → **Build desktop app** builds it on Windows and publishes a release
with the installer and the portable .exe. Bump `version` in `package.json` when
`main.js` changes. Locally: `npm ci && npm run dist:win` (on Linux the installer
needs Wine; `npx electron-builder --win portable` does not).

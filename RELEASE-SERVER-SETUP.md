# OperaSYNC public release server and signing setup

This v0.3.0 project is prepared for a **public GitHub Releases feed**. It is not live until the repository and Tauri signing key are configured by the admin.

## Security model

- Anyone can download OperaSYNC and read the public release feed over HTTPS.
- A client has the Tauri **public verification key** embedded in its build.
- Only the admin/release pipeline has the corresponding **private signing key**.
- Tauri refuses an update whose signature does not validate against the embedded public key. Do not add API tokens or private credentials to client code.
- GitHub repository write access controls who can trigger/publish official release assets. Keep write access limited to the admin.
- The public endpoint is not a secret. The cryptographic signature, not URL obscurity or a client-side shared password, is what establishes update authenticity.

## 1. Create the public repository

Create an empty **public** repository named `OperaSYNC` under the linked account `austinheimann36-pixel`:

https://github.com/new

Do not initialize it with a README, license, or .gitignore because this source folder already has those files.

In Terminal, from the project root:

```bash
git init -b main
git add .
git commit -m "Prepare OperaSYNC v0.3.0 release pipeline"
git remote add origin https://github.com/austinheimann36-pixel/OperaSYNC.git
git push -u origin main
```

If the repository already exists, use its actual owner/name and remote URL instead.

## 2. Generate the Tauri update-signing key on the admin Mac

From the project folder:

```bash
mkdir -p ~/.tauri
npm run tauri signer generate -- -w ~/.tauri/operasync.key
```

Choose a strong passphrase and store it securely. Keep `~/.tauri/operasync.key` private and backed up offline. **Never commit it, put it in the ZIP, send it to friends, or include it in the app.** If lost, clients trusting the old public key cannot verify updates signed by a newly generated key.

Configure the app with the public key only:

```bash
npm run updater:configure -- ~/.tauri/operasync.key.pub austinheimann36-pixel/OperaSYNC
```

This writes the public key and the HTTPS `latest.json` endpoint into `src-tauri/tauri.conf.json`. Review and commit that change before distributing the first release.

## 3. Add the private signing key to GitHub Actions secrets

In the repository's Settings → Secrets and variables → Actions, add:

- `TAURI_SIGNING_PRIVATE_KEY`: the contents of `~/.tauri/operasync.key` (private; never share it).
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: the passphrase chosen during key generation.

The public key is safe to commit in `tauri.conf.json`; the private key and passphrase must remain GitHub Actions secrets and admin-controlled.

## 4. Publish a release as admin

1. Make code changes and test them locally.
2. Commit the source changes to `main`.
3. Run the version/tag script:

```bash
npm run release:publish -- 0.3.1
```

The script updates the package, Tauri, Cargo, and frontend version values, commits the version change, creates tag `v0.3.1`, and pushes it. The GitHub Actions workflow builds Apple Silicon and Intel packages, signs updater artifacts, and uploads a `latest.json` manifest to a **draft** GitHub Release.
4. Review the draft release and its assets. Publish the release on GitHub when ready.

Only repository users with write permission can push a release tag or modify release secrets. Keep those permissions limited to the admin.

## 5. How regular clients update

A packaged OperaSYNC build uses the Tauri updater endpoint:

`https://github.com/austinheimann36-pixel/OperaSYNC/releases/latest/download/latest.json`

The `/update` command checks this endpoint. When a newer release exists, Tauri downloads the platform-matching artifact, verifies its signature against the embedded public key, and only then proceeds to installation. The separate native updater monitor displays the OperaSYNC MP4 loader, live bytes/percentage, approximate remaining time, install phase, and relaunch state.

The GitHub Release and manifest are public by design. The updater does not rely on an embedded client secret (which could be extracted from an app). A copied or forged update file is not accepted without a valid signature from the admin's private key.

## macOS distribution note

Tauri update signatures authenticate update bundles to OperaSYNC. They are separate from Apple's Developer ID code signing and notarization. For the smoothest installation experience for friends, sign and notarize the `.app`/`.dmg` with an Apple Developer ID identity and configure the corresponding CI secrets. Without this, macOS Gatekeeper may show additional warnings on first installation. See Apple's distribution and notarization guides.

## Architecture support

The release workflow builds separate `darwin-aarch64` (Apple Silicon) and `darwin-x86_64` (Intel) update artifacts. The embedded updater monitor is built as a universal macOS helper so it can run in either package.

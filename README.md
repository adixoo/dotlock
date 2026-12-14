# Dotlock

A desktop vault for `.env` files. Paste a whole `.env`, and Dotlock splits it into variables, sorts them by
project and source (Supabase, Redis, Stripe…), marks each one as a secret or config, and keeps them all in one
encrypted file.

## Features

- **Paste to add**: paste `.env` text anywhere (or into a Key field) and every variable becomes its own row;
  comments and broken lines are skipped. You can also import a `.env` file.
- **Secret or config, decided for you**: names such as `*_KEY`, `*_TOKEN`, `*_SECRET` and URLs with a password count
  as secrets; public prefixes such as `NEXT_PUBLIC_` and `VITE_` count as config. You can switch any row.
- **Projects and groups**: each project keeps its own variables; turn on **Group** to see them by source.
- **Bulk actions**: select variables, a whole group or everything shown, then copy them as `.env`, move them to
  another group, or delete them.
- **Projects**: rename or delete a project from the sidebar.
- **Safe copying**: copied values are cleared from the clipboard after 30 seconds.
- **Auto-lock** after 5 idle minutes.

## Security

The vault is a KeePass **KDBX4** file, so KeePassXC and other KeePass apps can open it too.

- Key derivation: **Argon2id** (64 MiB, 10 iterations, 4 lanes)
- Encryption: **AES-256**
- Values are stored as protected fields; saves are atomic (write to a temp file, then rename).

The master password cannot be recovered. Keep it safe.

The vault lives in the app data folder (`%APPDATA%\Dotlock\vault.kdbx` on Windows). Development builds use
`.dev-data/vault.kdbx` in the project instead, so testing never touches your real vault.

## Install

Download the installer from the [latest release](../../releases/latest) and run it.

## Development

Needs Node.js 20+, Rust (stable) and the [Tauri prerequisites](https://tauri.app/start/prerequisites/).

```sh
npm install
npm run tauri dev     # run the app
npm run check         # format check, typecheck, ESLint, clippy and Rust tests
npm run format        # format JS/TS and Rust
npm run tauri build   # build the installers
```

Built with Tauri 2, React 19, Tailwind CSS 4, shadcn/ui (Base UI), Motion and the `keepass` crate.

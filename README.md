# hermes-translate

A desktop plugin for [Hermes Agent](https://hermes-agent.nousresearch.com/) that translates any selected passage — a paragraph of a response, a sentence you did not follow — without leaving the app or pasting into another tool. Your last target language is remembered, so the second use is one click.

## What it does

- **Translate a selection**: select text in a response — a small floating toolbar appears beside it: one shared holder that stacks an icon per plugin (here the **Translate** icon). Click it to open the popup. The **“Translate selection”** palette command does the same from the keyboard.
- **Or translate the clipboard**: run **“Translate clipboard text”** — the plugin reads the clipboard explicitly for that command.
- A popup shows the source text, a language picker, and the result.
- **12 presets** — English, Chinese (Simplified), Chinese (Traditional), Japanese, Korean, Spanish, French, German, Portuguese, Russian, Arabic, Hindi — plus **Custom…** for any other target.
- **Remembers the language.** Pick Chinese (Simplified) once; every later popup opens, translates immediately, and shows the result. Change the language any time from the same picker — the choice is stored with the plugin (`hermes.plugin.translate.target_language`).
- **Copy** puts the translation on the clipboard; **Close** (or Escape) dismisses the popup.

## Where the selected text goes

The translation is one `llm.oneshot` gateway call: the selected (or clipboard) text, plus a translation instruction, is sent to **the model provider configured in your Hermes profile** — the same model the focused chat uses — and the reply is shown in the popup. The text therefore leaves this machine for that provider. The plugin stores nothing of it: the only value kept is the last target language (plugin storage). It uses no key of its own.

## Installation

**From the Hermes plugin catalog** (the reviewed commit-pinned listing):

```bash
hermes plugins install translate
```

**Manually** — the folder name must match the plugin id:

```bash
# Windows: %USERPROFILE%\.hermes\desktop-plugins\translate\
# macOS / Linux: ~/.hermes/desktop-plugins/translate/
mkdir -p ~/.hermes/desktop-plugins/translate
cp desktop/plugin.js ~/.hermes/desktop-plugins/translate/plugin.js
```

Then in the Hermes desktop app, open the command palette (⌘K / Ctrl+K) → **Reload desktop plugins**.

## Usage

1. Select the text you want translated.
2. Click the floating **Translate** button beside the selection (or run the palette command).
3. Choose a target language the first time. The translation appears in the popup.
4. Copy it, or close the popup and keep reading.

## How it works

A single-file plugin for the [Hermes Desktop Plugin SDK](https://hermes-agent.nousresearch.com/docs/developer-guide/desktop-plugin-sdk) — no build step, no dependencies beyond the SDK.

- A `CHAT_OVERLAY_AREA` selection toolbar (the small Translate button) and **palette commands** (`PALETTE_AREA`) trigger it; the clipboard command is the explicit clipboard action. The overlay is an SDK-hosted layer — the plugin reads the current selection and renders only its own button.
- The translation is the gateway JSON-RPC call `llm.oneshot` with a translation instruction and the text. When a chat is focused, its `session_id` is passed so the call uses that session's own model; there is no separate API key to configure.
- Stale responses are dropped: every request carries a sequence check, so switching language mid-flight cannot leave an old translation on screen.
- No app menu is replaced and no host markup is touched.

### Known limitation

The session-less path (no chat focused) is rejected by some providers. With OpenCode Go, for example, the call fails with `MissingSessionID … Request is missing x-opencode-session`. Translating from within an open session — the normal case — passes the session id and works.

## Requirements

- Hermes desktop app (the plugin system is desktop-only; the CLI/gateway does not load desktop plugins).
- A Hermes build with the desktop plugin SDK (`@hermes/plugin-sdk`).
- A configured model provider (the plugin borrows it; it has no key of its own).

## Uninstall

Delete the `translate` folder from `desktop-plugins/` and reload plugins. You can also disable the plugin from **Settings → Plugins** without deleting it.

## License

[MIT](LICENSE)

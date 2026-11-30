# dsh-quote-side-chat

> 中文说明见 [README.zh.md](./README.zh.md)

Quote text from a conversation into a tray above the composer, reply to each
quote inline, and send them all as one message — while a side chat in the right
sidebar keeps working next to the main turn.

![Design mockup · overview](docs/overview.png)

> The three images are the v0.3 design mockups, not screenshots.

## Features

- **Selection toolbar.** Select text in a message to get *Quote to main chat ⌘⇧C
  / Ask in side chat / Copy*, plus a "N quoted" counter. The host positions and
  dismisses it.
- **Quote tray above the composer.** Each quote shows its number, the text
  (two lines, full text on hover, click to jump back to the source), its source
  and length, and its own reply box. Collapse, clear, and remove are supported.
- **Send together.** While the tray has quotes, Enter and the send button in
  the composer send *quotes + replies + composer text* as one message through
  the host's own submit pipeline, so model, permissions, and queueing behave as
  usual. A "Quotes N · Replies M" chip appears in the composer toolbar.
- **Paired rendering.** Sent messages show each quote as a block with its reply
  underneath; clicking a block jumps back to the original text.
- **Side chat in the right sidebar.** Like Claude Code's `/btw`: the side chat
  is a hidden fork of the main chat (host `sessionController.fork`), so it sees
  the whole conversation up to the latest finished turn and never interrupts
  it. When the main chat finishes a new turn, the next side question re-forks
  automatically; earlier side answers stay above a divider. Every answer can be
  brought back directly or summarized first (the summary lands in the tray
  automatically). Stop and retry are available.
- **Model and reasoning effort.** Follows the main chat by default; pick
  another model or reasoning level for the side chat only. The main chat and
  the global default model are not changed.
- **Look up when needed.** Off by default (no tools); when on, the side chat
  may read workspace files, read-only.
- **Theme and locale aware.** Colors come from `--dsw-alias-*` tokens; UI copy
  ships in Chinese and English.

## Install

Straight from GitHub, no checkout needed:

```bash
dsh plugin add github:sleepray/dsh-quote-side-chat
```

From a local checkout:

```bash
dsh plugin install /absolute/path/to/dsh-quote-side-chat
```

Then open **Plugins** and confirm the row is enabled. After upgrading, restart
the app: the host half runs in the DSH service process, so reloading the window
only updates the browser half.

## Usage

| Action | How |
|---|---|
| Quote the selection | Select text → *Quote to main chat*, or `⌘⇧C` |
| Reply to one quote | Type in the box under that quote (`Enter` = newline) |
| Move between reply boxes | `Tab` / `⇧Tab`; `Tab` on the last one returns to the composer |
| Send everything | Enter / send button in the composer, `⌘↵` in a reply box, or the tray footer link |
| Ask in the side chat | Select text → *Ask in side chat*; the selection is attached as context |
| Bring an answer back | *Bring back* / *Summarize & bring back* under the answer, or select part of it |

## Limitations

- Taking over Enter relies on the host composer's `data-composer-card` marker;
  if that changes, use the tray footer link to send.
- Only one plugin's selection toolbar shows per selection (host registry order).
- Side sessions stay archived except while a turn runs, so a forked copy of the
  main chat may briefly show in the session list during a side turn. After a
  host restart the next question re-forks; earlier answers are read from disk.
- Each side question carries the full main-chat context and relies on the main
  chat's prompt cache to be fast. The plugin keeps the fork's Agent Team mode in
  sync (same system prompt and tools), and pins side requests to the main
  chat's upstream route: OpenCode Go routes by `x-opencode-session` (also sent
  as `prompt_cache_key`), so a host-side wrapper around global `fetch` swaps the
  side session's value for the main chat's — only when the value equals a side
  session id and both use the same model; everything else passes through, and
  the wrapper is removed when the plugin stops. Built-in pi-ai providers
  (including `dsh-opencode-go-router`) get the same via the
  `llm-pi-ai/request-headers` hook (not yet tested end to end).
- A side model or reasoning level different from the main chat cannot reuse
  its cache; no route pinning is done for a different model.
- Plugins that put changing content in the system prompt (e.g. the current
  search mode of `dsh-free-search`) invalidate the main chat's cache too.
- With lookup off, "no tools" is a prompt instruction, not a permission rule.
- Side-chat answers stream in through ~0.5 s polling, so they arrive in small
  bursts rather than token by token.
- Each answer card ends with a line such as `15s total · first output 2.8s ·
  cache hit 72%`: total runs from the question to the end of the turn, first
  output to the first streamed text or reasoning, and the cache hit rate is
  `cacheReadTokens / (inputTokens + cacheReadTokens)` of the turn's first
  request (shown in a warning color below 50%). First output is kept in host
  memory only, so answers from before a host restart show the other two. Time
  spent forking before the question is sent is not included.

## License

MIT

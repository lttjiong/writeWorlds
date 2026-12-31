<div align="center">

# WriteWorlds

**Write a long story on your Mac, with its world, plot threads and loose ideas beside it.**

<img src="docs/writeworlds.png" alt="WriteWorlds: world entries on the left, an entry in the middle, and every place that mentions it on the right" width="860">

</div>

## What it does

| | |
|---|---|
| **Chapters** | A quiet editor. Names from your world are underlined: hover to read, ⌘-click to open |
| **World** | People, places, factions, items, rules and events, each an idea, canon or retired |
| **Plot threads** | Mark where each is planted, touched and paid off. It's flagged after ten quiet chapters |
| **Ripple check** | Changed something? See every place that mentions it and tick each one off |
| **Quick capture** | ⌥⌘N in any app saves an idea to your inbox while WriteWorlds is running |
| **Published lock** | Chapters readers have seen stay locked until you unlock them |
| **Nothing gets lost** | Older versions, undo for deletes, and a dated backup in a folder you choose |

## Install

You need a Mac and [Node.js](https://nodejs.org) 22.12 or newer.

```sh
git clone https://github.com/ltt026/writeWorlds.git
cd writeWorlds
npm install
npm run install-app
```

That builds WriteWorlds and puts it in Applications. To update, run `git pull`, then the last two lines again. To try it without installing, run `npm start`.

## Good to know

- **Your world is a folder of Markdown files.** You can open it in Obsidian or any text editor, even while WriteWorlds is running.
- **Keep your world outside this repository.** This repository is public.
- **Pick a backup folder**, ideally in iCloud Drive or on another disk. It keeps the last 30 days you used the app.
- **Names match capitals.** An entry called Mark finds "Mark", not "mark". Add nicknames under **Also called**.
- **Retired entries stay searchable** but leave the lists, the underlines and the ripple check.

## Your files

| | |
|---|---|
| `chapters/` `world/` `threads/` `inbox/` | Your writing, one file each |
| `.writeworlds/history` | Older versions |
| `.writeworlds/trash` | Deleted files |

## Where things are in the code

| | |
|---|---|
| `lib/world.js` | Reads and writes a world. Works without the app |
| `lib/text.js` | Finding names, counting words |
| `main.js` | Windows, menus, backups |
| `ui/` | The page |

`npm test` checks the files side. `npm run test:app` drives the real app.

## Credits

Designed by [luke](https://github.com/ltt026), built with Claude.

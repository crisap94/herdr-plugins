# desktop

The Herdr desktop app side of this repository: the mods, one folder each.

| Folder | What it is |
| --- | --- |
| `mods/tab-recap/` | The Tab Recap mod for the Herdr app. It stands alone: copy the folder to `~/.config/herdr-app/mods/tab-recap/` and it works. It reads the plugin's daemon over the local API, or the JSON files the daemon writes, and nothing else. |

herdr-app shows the session's recap: a session that the herdr TUI also follows has one set of open items, the same in both, and a tab that starts showing it shows the items at once (`TAB_RECAP_SESSION_SCOPES`, on by default; see `tab-recap/GUIDE.md`, "One session, one recap").

## Install the mod

```bash
cp -r desktop/mods/tab-recap ~/.config/herdr-app/mods/tab-recap
herdr-app check ~/.config/herdr-app/mods/tab-recap
```

`mods/tab-recap/RECIPE.md` has the key bindings and the optional chip, pane header and recap column layout blocks. Place the floating chip on the terminal block when using the recap column. The mod starts the shared tab-recap daemon through `tab-recap-desktop ensure` (see `tab-recap/docs/REFERENCE.md`, "Desktop app") and has data from it.

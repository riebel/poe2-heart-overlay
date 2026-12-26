# Heart Overlay

**Crafting a Heart of the Well in Path of Exile 2? This overlay shows you which option to take and what your Heart is worth.**

![The overlay marks the best of three options](docs/images/reveal.png)

- **Marks the best option** after every reveal at the Well of Souls
- **Knows the prices** from the official trade site
- **Checks whether the modifiers fit together**, so you don't mix caster and attack stats
- **Tells you if an Omen of Abyssal Echoes is worth it** before the last reveal
- **Suggests a price** for the finished Heart, or tells you to reforge it

## Get started

1. **Download** the latest version from the [Releases page](https://github.com/riebel/poe2-heart-overlay/releases/latest):
   - **Setup** (`...-setup.exe`): installs the overlay and can put an icon on your desktop. Best for most people.
   - **Portable** (`...-portable.zip`): unpack it anywhere and start `HeartOverlay.exe`. Nothing gets installed.
2. **Start** Heart Overlay. You will find its icon next to the Windows clock, and a short line in the game tells you that it is running.
3. **Play.** Put a Heart into the Well and click Reveal. The rest happens by itself.

> Windows may say it doesn't know this program, because it isn't signed. Click **More info**, then **Run anyway**.

### Your game needs to be set to

- **English**
- **Windowed** or **Windowed Fullscreen**
- any common screen format: 16:9, 16:10, 4:3 and ultrawide (21:9, 32:9), at least 1080 pixels high

Other game languages are planned. You need Windows 10 or 11. The standalone version and the Steam version of the game both work.

## What you see

### After each reveal

The green frame is the option to take. Next to every option, from top to bottom:

- **Ø** on the frame is what such a Heart ends up at on average. The highest one gets the green frame, but a **bad fit** loses it to an option that is nearly as good and has the same chance. If two show the same, the reason for the choice stands next to it, for example **best fit** (goes well with your other modifiers) or **best chance**.
- **10 chaos → 43 divine** is what your Heart is worth right now with this option, and the most it can still become.
- **The bar** shows how likely each outcome is: brown is little value, white is good, gold is great. All three options use the same limits, usually 1 and 5 divine, so you can compare them.
- **The small squares** tell you what is still missing for white and gold, and what the Heart would be worth then. With **/** or a comma, one of the modifiers is enough. With **+** you need all of them. **…** means there are more.

A high price behind the arrow alone is no reason to take an option: it is usually a rare hit, and **Ø** already includes it. **bad fit** warns you that an option works against a modifier you already have.

These are estimates from asking prices. They treat every modifier as equally likely, and how high yours rolled only counts once the overlay searches live.

A **+** after a number means it may be even more, because some prices are still missing. A **dashed frame** means the overlay is still checking prices, so wait a moment.

### Before the last reveal

![Whether an Omen of Abyssal Echoes is worth it](docs/images/omen.png)

The overlay compares what an Omen of Abyssal Echoes adds to your Heart with what it costs. **some prices missing** means the result could still change.

Need to buy one first? Just walk away from the Well: the advice disappears and comes back when you open the Well again.

### When the Heart is done

![The final price of the Heart](docs/images/final-price.png)

**List for** is the price to ask. It is a little lower when others already sell a Heart with rolls as good as yours: **3 equal from 15** tells you how many and from which price. **equal from 14** without a number means that your rolls beat every cheaper offer and the cheapest Heart as good costs 14: you can try to ask for more. If you see **Reforge** instead, selling is hardly worth it: the Heart would bring no more than 1 divine. You can choose another limit in the settings.

## Keys

| Key | |
|---|---|
| `F7` | Read the options again |
| `F8` | Start over with a new Heart |

## Settings

Right-click the icon next to the clock and choose **Settings**.

![The settings](docs/images/settings.png)

- **Keys:** click a field, press the key you like, save.
- **Reforge up to (divines):** if the finished Heart sells for this much or less, you see **Reforge** instead of a price. Decimals work too, such as 0.5. With 0 nearly every Heart gets a price.
- **Folder of Path of Exile 2:** found by itself, for the standalone version and for Steam. Only choose it yourself if it says "Not found".
- **Tell the price server which mod combinations have no price yet:** the server then looks up the price, and everybody needs fewer searches. Only the names of three mods are sent, never your prices, your Hearts or who you are. Untick it and nothing is sent.
- **Updates:** new versions install themselves and the overlay restarts. It waits until you are done at the Well. Turn it off and you will only see a short line in the game. To check or install yourself, right-click the icon next to the clock and choose **Check for updates**.

## Questions

**It says "Short break" or "Live search locked". Is it broken?**
No. The trade site only allows a certain number of searches. The overlay waits and carries on by itself, and the timer shows how long.

**The overlay doesn't show up.**
Check the three game settings above. Then press `F7` while the three options are visible.

**Why didn't my Heart sell for that price?**
Prices come from what other players are asking, not from finished sales. Treat them as a good guide, not a promise.

**Does it play for me?**
No. It never clicks or types anything and doesn't change the game's files or read its memory. It looks at the screen when you click at the Well, walk away from it, open or close a window such as your inventory, or press `F7`. If it still has a tip for you, it checks for up to four seconds after a click whether the Well has opened. It also reads in the game's log file which area you enter, and in its settings file which keys open those windows. Your chat is not saved or sent anywhere, and it never asks for your account.

**Can I close my inventory while revealing?**
Yes. The Well moves when you open or close your inventory or character window, and the prices move along with it.

**Is it allowed?**
It is not an official tool, and Grinding Gear Games has not approved it. Use it at your own risk.

**Something is wrong. How do I report it?**
Open an issue here and describe what you saw, best with a screenshot. It helps a lot to add the file `overlay-log.jsonl`: right-click the icon next to the clock, choose **Data folder** and open the folder `log`. The file lists the options the overlay read, the prices it showed and where your game is installed. It contains no chat.

**How do I remove it?**
Setup: uninstall it like any other Windows program. Portable: delete the folder.

---

This product isn't affiliated with or endorsed by Grinding Gear Games in any way.

Want to build it yourself or see how it works? Read [the developer notes](docs/DEVELOPMENT.md). Software used: [THIRD-PARTY.md](THIRD-PARTY.md). The code is under the [MIT License](LICENSE); pictures from the game belong to Grinding Gear Games.

Made by Riebel.

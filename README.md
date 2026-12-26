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

These are estimates from asking prices. The overlay starts with equal chances. After 200 confirmed draws of prefixes or suffixes it gradually adjusts their chances from your local observations. Live comparisons use your actual rolls. A high roll can also improve the forecast before the final reveal when recent offers support a premium.

A **+** after a number means it may be even more, because some prices are still missing. A **dashed frame** means the overlay is still checking prices, so wait a moment.

### Before the last reveal

![Whether an Omen of Abyssal Echoes is worth it](docs/images/omen.png)

The overlay compares what an Omen of Abyssal Echoes adds to your Heart with what it costs. **some prices missing** means the result could still change.

Need to buy one first? Just walk away from the Well: the advice disappears and comes back when you open the Well again.

### When the Heart is done

![The final price of the Heart](docs/images/final-price.png)

**List for** is a starting price based on competing offers. **Quick** is the optional lower asking price if you want to sell faster. **3 equal from 15** means three loaded offers have at least your rolls on the compared modifiers and start at 15 divine. **Equal from 14** means the cheapest comparable offer was above the estimate. **Best rolls** applies only to offers the overlay checked.

**Keep · check price** means the estimate is uncertain or near your reforge limit. Keep the Heart for a closer look. **Reforge** requires a live comparison well below your limit. Neither a table price alone nor a quick sale discount can trigger it.

The overlay checks all four modifiers on offers it has already loaded. A higher price requires at least two independent sellers with comparable rolls and similar asking prices. A Heart with three strong rolls can get **Keep** even when its best pair looks cheap.

### Saved prices on hover (beta)

Enable **Show saved Heart prices on hover** in **Settings**. Pause the pointer over a completed Heart in your inventory or stash. A small label beside the English tooltip shows your saved price and the time you finished the Heart. It stays while the Heart is recognized. Older estimates can be out of date.

The overlay matches all four modifiers and their rolls against the local journal, in any order. If two Hearts are identical, the most recent record wins. A partial, unclear or ambiguous match shows nothing. Try moving the pointer away and back, or open **Sales journal**. This feature uses local Windows text recognition and makes no trade requests. Hover images are discarded.

### Sales journal

Open **Sales journal** from the tray icon. It reads completed Hearts and advice from your local overlay log. Enter the listed price, sale price and total cost in divines, plus the time to sell in hours. Leave unknown fields blank. The summary shows net proceeds for sales with recorded costs. Sales are entered manually and stay in your data folder.

## Keys

| Key | |
|---|---|
| `F7` | Read the options again |
| `F8` | Start over with a new Heart |

## Settings

Right-click the icon next to the clock and choose **Settings**.

![The settings](docs/images/settings.png)

- **Keys:** click a field, press the key you like, save.
- **Reforge up to (divines):** the upper limit for considering a reforge. The overlay recommends keeping a Heart from 80% of this threshold up to the limit. Decimals work too, such as 0.5. With 0 nearly every Heart gets a price.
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
No. It never clicks or types anything and doesn't change the game's files or read its memory. It looks at the screen when you click at the Well, walk away from it, open or close a window such as your inventory, or press `F7`. If it still has a tip for you, it checks for up to four seconds after a click whether the Well has opened. With saved prices on hover enabled, it also reads a region around the resting pointer near the sides of the game window. It also reads in the game's log file which area you enter, and in its settings file which keys open those windows. Your chat is not saved or sent anywhere, and it never asks for your account.

**Can I close my inventory while revealing?**
Yes. The Well moves when you open or close your inventory or character window, and the prices move along with it.

**Is it allowed?**
It is not an official tool, and Grinding Gear Games has not approved it. Use it at your own risk.

**Something is wrong. How do I report it?**
Open an issue here and describe what you saw, best with a screenshot. It helps a lot to add the file `overlay-log.jsonl`: right-click the icon next to the clock, choose **Data folder** and open the folder `log`. The file lists the options the overlay read, the prices it showed and where your game is installed. It also supplies the history shown in the sales journal. It contains no chat.

**How do I remove it?**
Setup: uninstall it like any other Windows program. Portable: delete the folder.

---

This product isn't affiliated with or endorsed by Grinding Gear Games in any way.

Want to build it yourself or see how it works? Read [the developer notes](docs/DEVELOPMENT.md). Software used: [THIRD-PARTY.md](THIRD-PARTY.md). The code is under the [MIT License](LICENSE); pictures from the game belong to Grinding Gear Games.

Made by Riebel.

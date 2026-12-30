# Heart Overlay

**Crafting a Heart of the Well in Path of Exile 2? This overlay shows you which option to take and what your Heart is worth.**

![The overlay marks the best of three options](docs/images/reveal.png)

- **Marks the best option** after every reveal at the Well of Souls
- **Knows the prices** from the official trade site
- **Checks whether the modifiers fit together**, so you don't mix caster and attack stats
- **Tells you if an Omen of Abyssal Echoes is worth it** before reveals 3 and 4
- **Suggests a price** for the finished Heart, or tells you to reforge it

## Get started

1. **Download** the latest version from the [Releases page](https://github.com/riebel/poe2-heart-overlay/releases/latest):
   - **Setup** (`...-setup.exe`): installs the overlay and can put an icon on your desktop. Best for most people.
   - **Portable** (`...-portable.zip`): unpack it anywhere and start `HeartOverlay.exe`. Nothing gets installed.
2. **Start** Heart Overlay. You will find its icon next to the Windows clock, and a short line in the game tells you that it is running.
3. **Play.** Put a Heart into the Well and click Reveal. The rest happens by itself. With any other item in the Well the overlay stays quiet.

> Windows may say it doesn't know this program, because it isn't signed. Click **More info**, then **Run anyway**.

### Your game needs to be set to

- **English**
- **Windowed** or **Windowed Fullscreen**
- any common screen format: 16:9, 16:10, 4:3 and ultrawide (21:9, 32:9), at least 1080 pixels high

Other game languages are planned. You need Windows 10 or 11. The standalone version and the Steam version of the game both work.

## What you see

### After each reveal

The green frame is the option to take. Next to every option, from top to bottom:

- **Ø** on the frame is what such a Heart ends up at on average. Hearts up to your limit for reforging count as 10 chaos, because you would reforge them. So **Ø** can be lower than what the Heart is worth right now. The highest one gets the green frame, but a **bad fit** loses it to an option that is nearly as good and has the same chance. If two show the same, the reason for the choice stands next to it, for example **best fit** (goes well with your other modifiers) or **best chance** (clearly more likely than both others to reach a good price). **close call** means there is hardly any difference.
- **10 chaos → 43 divine** is what your Heart is worth right now with this option, and the most it can still become.
- **The bar** shows how likely each outcome is: brown is little value, white is good, gold is great. Brown ends at your limit for reforging (1 divine unless you change it in the settings): such a Heart most likely ends up as **Reforge**. Gold usually starts at 5 divine. If all three options are almost certain to get there, both limits move up. All three options use the same limits, so you can compare them. If one of the options is already worth more than your limit, brown means it brings nothing beyond that: with **2 divine** and 45% brown, 45 of 100 such Hearts stay at 2 divine or less.
- **The small squares** tell you from what to what the prices in white and gold go, and the shortest way there: the modifiers that are still missing. They are an example, not the price of exactly these modifiers. With **/** or a comma, one of the modifiers is enough. With **+** you need all of them. **…** means there are more ways, often cheaper ones.

A high price behind the arrow alone is no reason to take an option: it is usually a rare hit, and **Ø** already includes it. **bad fit** warns you that an option works against a modifier you already have. It never stands on the green frame: if such an option is still the best one, just take it.

These are estimates from asking prices. The overlay starts with equal chances. After 200 confirmed draws of prefixes or suffixes it gradually adjusts their chances from your local observations. Live comparisons use your actual rolls. A high roll can also improve the forecast before the final reveal when recent offers support a premium.

A **+** after a number means it may be even more, because some prices are still missing. A **dashed frame** means the overlay is still checking prices, so wait a moment.

### Before reveals 3 and 4

![Whether an Omen of Abyssal Echoes is worth it](docs/images/omen.png)

After you confirm your second and third choices, the overlay compares what an Omen of Abyssal Echoes adds to your Heart with what it costs. **Worth it** means the estimated gain exceeds the cost by more than 20%. **some prices missing** means the result could still change. Before reveal 3 this box only appears when the omen is worth it. If you see nothing, just go on, or press `F7` to see the numbers.

Before reveal 3, both estimates allow for another omen on reveal 4. The overlay decides separately for each possible third modifier. **net with omen** on an option means its average includes the benefit of that last omen and deducts its cost. The bar shows the chances of reaching each price for the finished Heart. After you confirm, the overlay checks again with your actual choice.

Need to buy one first? Just walk away from the Well: the advice disappears and comes back when you open the Well again.

With the omen active on reveal 3 or 4, the overlay frames the reroll button when the three options are worth less than another try. On reveal 4 each option also shows its **chance to improve**: how likely another try brings something worth more. The box beside the button shows what another try is worth on average (**Ø**), and a bar with its chances: brown ends as **Reforge**, white is worth selling but no better than your best option, gold is better. If all three options are only good for reforging, gold starts at 5 divine. **Best possible roll** names the most valuable modifier you could get. The box disappears once you have rerolled.

### When the Heart is done

![The final price of the Heart](docs/images/final-price.png)

**List for** is a starting price based on competing offers. **Quick** is the optional lower asking price if you want to sell faster. **3 equal from 15** means three loaded offers have at least your rolls on the compared modifiers and start at 15 divine. **Equal from 14** means the cheapest comparable offer was above the estimate. **Best rolls** applies only to offers the overlay checked. **Your rolls** means the overlay searched once more for rolls at least as good as yours, because the cheaper offers had lower ones. It does that for expensive Hearts and for modifiers with a 2 where only 1 or 2 is possible, such as Mana on Kill.

**297 offers without this mod** means that this option does not raise the price. The offers are for modifiers you already have, so all three options can show the same number.

A finished Heart always gets one of two answers: a price to list it for, or **Reforge**.

**Reforge** means the Heart is worth no more than your limit and the overlay knows of nobody asking more for something like it. It also appears when no live search was left and the price comes from the saved table. When all three options of the last reveal are clearly cheap, it appears at once, without a live search. A quick sale discount never triggers it.

If others ask more for something like your Heart, that is the price you see, and the line below says where it comes from. **Equal rolls** are Hearts with rolls at least as good as yours. **Few alike** means that hardly anybody sells these modifiers together. **4-mod offers** are Hearts with all four of your modifiers. These are asking prices, so if your Heart does not sell, lower the price.

There is no answer only while something is missing: **search paused** means the overlay goes on by itself after the countdown, **not all read** means you should read the options again with `F7`, and **search limit reached** means a price is unknown and no live search is free right now. Leave the options open, wait a few minutes and press `F7`. If a price to list for stands below **search limit reached**, it comes from the saved table and may be too low. Waiting and pressing `F7` checks it live. **Prices missing** means that a price could not be found out at all.

The overlay checks all four modifiers for each option against recent live offers. When the leading Heart is worth at least 2 divine and each modifier looks promising, it can spend one more search on all four together if enough searches are left. It compares equal or better rolls separately from slightly lower rolls.

Two independent sellers must agree within 25% to raise the suggested price. Above three times the initial estimate, it takes three sellers. If the two lowest comparable offers are far above the estimate but do not agree, the header shows both, and the cheaper one is the price to list for. Three high rolls alone can still lead to **Reforge** when the market has plenty of low-priced offers.

### Saved prices on hover (beta)

Enable **Show saved Heart prices on hover** in **Settings**. Pause the pointer over a completed Heart in your inventory or stash, also while the Well is open. A small label at the English tooltip shows your saved price and the time you finished the Heart. It stays while the Heart is recognized. Older estimates can be out of date.

The overlay matches all four modifiers and their rolls against your local overlay log, in any order. If two Hearts are identical, the most recent record wins. A partial, unclear or ambiguous match shows nothing. Try moving the pointer away and back. This feature uses local Windows text recognition and makes no trade requests. Hover images are discarded.

## Keys

| Key | |
|---|---|
| `F7` | Read the options again |
| `F8` | Start over with a new Heart |

## Settings

Right-click the icon next to the clock and choose **Settings**.

![The settings](docs/images/settings.png)

- **Keys:** click a field, press the key you like, save.
- **Reforge up to (divines):** Hearts worth up to this much get **Reforge**, unless something points to a higher price. Decimals work too, such as 0.5. With 0 nearly every Heart gets a price.
- **Folder of Path of Exile 2:** found by itself, for the standalone version and for Steam. Only choose it yourself if it says "Not found".
- **Tell the price server which mod combinations have no price yet:** the server then looks up the price, and everybody needs fewer searches. Only the names of three mods are sent, never your prices, your Hearts or who you are. Untick it and nothing is sent.
- **Updates:** new versions install themselves and the overlay restarts. It waits until you are done at the Well. Turn it off and you will only see a short line in the game. To check or install yourself, right-click the icon next to the clock and choose **Check for updates**.

## Questions

**It says "Short break" or "Live search locked". Is it broken?**
No. The trade site only allows a certain number of searches. The overlay waits and carries on by itself, and the timer shows how long. If a short break shows up before you start a Heart, waiting for it means that Heart can get a live price.

**The overlay doesn't show up.**
Check the three game settings above. Then press `F7` while the three options are visible.

**Why didn't my Heart sell for that price?**
Prices come from what other players are asking, not from finished sales. Treat them as a good guide, not a promise.

**Does it play for me?**
No. It never clicks or types anything and doesn't change the game's files or read its memory. It looks at the screen when you click at the Well, walk away from it, open or close a window such as your inventory, or press `F7`. If it still has a tip for you, it checks for up to four seconds after a click whether the Well has opened. With saved prices on hover enabled, it also reads a region around the resting pointer near the sides of the game window, and at the open Well also in the middle. It also reads in the game's log file which area you enter, and in its settings file which keys open those windows. Your chat is not saved or sent anywhere, and it never asks for your account.

**Can I close my inventory while revealing?**
Yes. The Well moves when you open or close your inventory or character window, and the prices move along with it.

**Is it allowed?**
It is not an official tool, and Grinding Gear Games has not approved it. Use it at your own risk.

**Something is wrong. How do I report it?**
Open an issue here and describe what you saw, best with a screenshot. It helps a lot to add the file `overlay-log.jsonl`: right-click the icon next to the clock, choose **Data folder** and open the folder `log`. The file lists the options the overlay read, the prices it showed and where your game is installed. It also supplies saved prices on hover. It contains no chat.

**How do I remove it?**
Setup: uninstall it like any other Windows program. Portable: delete the folder.

---

This product isn't affiliated with or endorsed by Grinding Gear Games in any way.

Want to build it yourself or see how it works? Read [the developer notes](docs/DEVELOPMENT.md). Software used: [THIRD-PARTY.md](THIRD-PARTY.md). The code is under the [MIT License](LICENSE); pictures from the game belong to Grinding Gear Games.

Made by Riebel.

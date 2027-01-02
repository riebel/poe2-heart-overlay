# Developer notes

## Build

Needs the .NET 10 SDK, Node.js 24 and, for the installer, Inno Setup 6.

```powershell
./build.ps1 -Version 0.1.0
```

The result is in `release/`: the setup and the portable ZIP. Both bring their own .NET and Node.js.

- `app/`: the overlay (C#, Windows Forms)
- `prices/`: prices and advice (TypeScript), started by the overlay. Tests: `npm test`
- `helper/`: the helper of the price table server (C#), only for its operator, see below
- `server/`: service and web server configuration for the price table (`prices/src/table-server.ts`)
- `prices/sim/`: the measuring stand for the price logic, see below
- `tests/clicks/`: the click test, see below
- `app/data/desecrated-mods.json`: the modifiers from the trade site, to be renewed when a league adds new ones

## Reading the screen

Each read also looks for the reroll button itself (`OptionReader.Rerolls`): the game shows it only with an active omen, and a reroll is advised only while it is there, whatever was said about the omen before. Before reveal 3 the word on the omen is asked for but shown only if it is worth it (`AskOmen`, `ShowPrices`); `F7` at the empty Well shows it in any case, and the log has the hidden ones with `shown: false`. A message of the game, such as a sale, can lie over the button during that read. So a click on an option at reveal 3 or 4 takes one look at the button's place while it has not been seen (`LookForReroll`, `reroll-late` in the log), and the prices are asked for again with it. One read per click on Reveal, on the reroll button of an Omen of Abyssal Echoes or press of `F7`. Every read also looks for the title "The Well of Souls": without it nothing is shown or counted, because other windows such as a trade show items at the same spot. It looks for the icon of a Heart in the Well as well (`OptionReader.HeartLikeness`): with any other item nothing is shown or counted, and the Heart taken out before goes on where it was. The log has such looks as `no-heart`. If another program is in front by then, the read waits until the game is back. One look at the title for each key or click that may open or close a window at the edge, as those move the Well to one of three places (`Layout`); the keys come from the game's `poe2_production_Config.ini` (`GameKeys`). While it has to warn that searches are used up, or the word on the omen is still to come after the second or third choice, it also looks after a click whether the Well is open: up to six times within four seconds, until it is, because the character walks there first. One look when a click means nothing at the Well or a key to walk with (WASD, arrows) is pressed or let go while it counts as open, because walking away closes it. The overlay sends no input to the game.

Optional hover prices use a separate click-through window. While the game is in front, also at the Well, the existing focus timer checks the pointer. It waits while another picture is being read, and the label keeps clear of the Well's title, options and prices. The reader tries up to two crops after movement, then rechecks a visible match about once a second. Only the local log supplies prices. The final confirmation records the chosen row's price and all four mods together. The hover reader also reconstructs earlier versions from picks and prices.

Run `HeartOverlay.exe --check-hover overlay-log.jsonl report.json` on a copy of the log to exercise reordered matches, wrong numbers and Windows OCR on synthetic tooltips. This is separate from testing live game fonts, scales and placement.

## Connections

- GitHub: the latest release
- the official trade site: searches, without a login
- poe.ninja: currency rates and popular builds
- `heart.vazzi.de`: price table. If the setting allows it, the overlay names combinations of three modifiers that are worth at least 1 divine and have no recent price there: `{ league, sets }`, sets of three modifier keys and nothing else. The environment variable `HEART_TABLE_URL` names another server, empty turns it off.

## Price table server

One search every 40 seconds at most, after a first refusal by the trade site every 47 seconds for good (`refusedAt` in `rate-state.json`), around the clock, with a quota of its own. The pace also spreads 94% of the trade site's limit for six hours evenly (`serverPace` in `prices/src/table-filler.ts`). The site names that limit with every answer, so a change counts from the next search on and is written to the log: 300 searches make it 77 seconds, 600 allow the 47. It needs Node.js 22 or newer and one file, `prices/dist/table-server.mjs` (`npm run build`):

- `table-server.mjs` to `/opt/heart-table/`
- `server/heart-table.service` to `/etc/systemd/system/`; it keeps its prices in `/var/lib/heart-table`
- `server/heart.vazzi.de.conf` to nginx, which hands out `GET /v1/table?since=<Unix milliseconds>` and takes `POST /v1/wanted`

It looks up pairs, every third modifier around a pair worth 2 divine or more, Mana on Kill on top of every pair with an expensive modifier (`lifted` in `prices/src/heart-table.ts`: no other suffix lifts the price of a valuable pair as much), and again whatever is valuable or old. When one seller has all of the cheapest offers it loads up to fifty; without a price even then the one before stays.

While nothing is due, and fewer than 100 prices of the table are within the next two hours, it explores (`prices/src/table-scout.ts`): combinations of three with an expensive modifier whose pairs are all cheap and have at least 200 offers. It takes those first whose modifiers and pairs lifted a price before, and any of them every fifth time. What it learns from is the table itself, nothing else is stored.

What players miss (`prices/src/table-requests.ts`) is searched in between, at most every fifth search while prices of the table are due. No player can send a price: the server searches each combination itself. It takes 40 combinations per address and day, keeps at most 200 from players waiting (the operator's own lists do not count), and forgets addresses after a day. An optional `sample.json` in its data folder, a list of three modifier keys each, is searched once in the same way.

Changes to the modifiers, the table or the search limits have to be brought there too.

### Helper

A second computer of the operator can search part of the table with its own quota while no Path of Exile runs on it. `./build-helper.ps1` builds `release/HeartHelper`; it is not part of the releases. `HeartHelper.exe` is an icon next to the clock (double-click: pause) that starts `prices/src/helper.ts` ten minutes after the game has ended and stops it within a second or two when the game starts.

- The server hands out every combination, to itself too, and reserves it for five minutes (`prices/src/table-work.ts`), so nothing is searched twice. A stopped helper gives its combination back.
- One search every 75 seconds at most: five of the thirteen searches in ten minutes stay free for a game started all of a sudden. It also takes no more than about half of the limit for six hours (`helperPace`), by the limit the trade site names at the time: 300 searches make it 150 seconds. The overlay knows nothing about the helper and does not count its searches.
- It waits until ten minutes after the last search of the overlay and of the programs named in `others`.
- It names every three modifiers of the finished Hearts in the overlay's log; the server queues those without a price, behind what players ask for. Fifty per round: nginx refuses a dozen messages in a row.
- At each start it first looks up again the prices of three modifiers that the overlay had to show at reveal 4 in the last seven days although they were 48 hours old or more, each once per showing (`shownOld` in `prices/src/helper-link.ts`). The server keeps only those fresh that are worth 2 divines or belong to a valuable pair.

`POST /v1/helper` works only with the key in `helper-key` in the server's data folder; without that file it does not exist. The same key goes into `data/helper.json` next to `HeartHelper.exe`:

```json
{ "key": "…", "overlay": "C:\\…\\HeartOverlay\\userdata", "others": ["C:\\…\\rate-state.json"] }
```

To try it out without the game: `HeartHelper.exe --try <name of a program> <seconds to wait after it has ended>`.

## Settings and data

The settings window writes `settings.json` in the data folder (right-click the icon, **Data folder**). The data folder is `%LOCALAPPDATA%\HeartOverlay`, in the portable version `userdata` next to the program. `HEART_DATA_DIR` overrides both. Uninstalling keeps it.

The game's log `logs\Client.txt` tells which area the player is in. `app/GameLog.cs` finds it through the entries of the Grinding Gear Games launcher, Steam and Epic; with several installations the one used last counts.

## Updates

`app/Updates.cs` asks GitHub for the latest release 15 seconds after the start, then every hour, and when the user chooses **Check for updates** in the menu of the tray icon. It installs only a file of this repository whose SHA-256 matches the one GitHub states.

- Installed copy: runs the new setup silently (`/UPDATE`), which waits for the overlay to end and starts it again.
- Portable copy: the unpacked new version replaces the old files (`--replace`) and keeps `userdata`.
- A failed update or a damaged download is tried again after a day at the earliest, a download that was cut off with the next look. A copy you built yourself only tells about new versions.

Pre-releases are not offered. `build.ps1` takes the repository from the git remote `origin`.

To try out an update, build two versions with `-UpdateServer http://127.0.0.1:<port>` and `-InstanceName <name>` and serve GitHub's answer yourself.

## Local pricing data

- `draws.json` keeps counts of eligible and observed modifiers in this league. The first draw of each confirmed reveal counts once. After 200 draws on one side, smooth each frequency toward uniform with 30 prior appearances and clamp weights to 0.5–1.5. The model weights each possible set of three by the product of its weights. These are estimated probabilities.
- Each refreshed server entry may carry the last three price observations and up to ten cheapest independent offers with their rolls in sorted key order. No seller names are saved. Old tables and helpers remain readable. Update the server and helper bundles to collect these samples. Sparse samples can block a reforge but cannot set a firm price.

## Making a release

```powershell
git tag v0.2.0
git push origin v0.2.0
```

GitHub Actions (`.github/workflows/release.yml`) runs the tests, builds both files and creates a pre-release with them. Try it out. Then edit the release on GitHub, untick **Set as a pre-release** and tick **Set as the latest release**: from then on every overlay installs it by itself. The file names must stay as they are.

Every push to `main` and every pull request runs `.github/workflows/check.yml`: types, tests, whether the overlay compiles and the click test.

## Checks without the game

`HeartOverlay.exe --places <empty folder>` checks finding the log, changing the files and counting the reveals, `--settings <picture.png>` draws the settings window, `--check <pictures> <result.json>` reads pictures of the options, of the title (`well/`), of the place for the reroll button (`reroll/`) and of the place for the item (`item/`).

The click test plays random sequences of Reveal, choices, Confirm, `F7`, rerolls, Alt+Tab, closing the Well, other items in it and windows that move it against a made-up game and compares what the overlay believes with what that game did:

```powershell
dotnet run --project tests/clicks -c Release -- 1000 1
```

The numbers are how many sequences and the first seed; the same seed always plays the same sequence. A sequence that ends in a difference is cut down to the steps it needs. `tests/clicks/Game.cs` holds what is known about the game's behaviour, `StandIns.cs` replaces the clock, the screen, the text recognition and the prices. So it says nothing about reading the screen or about the prices themselves.

A Heart that is clearly below the limit for reforging by all its pairs gets one search, for its best pair. If one of the modifiers is expensive, meaning that it brings 5 divines or more with some other one, and no pair of the Heart reaches 2 divines, the first search goes to the most promising three modifiers instead, and the pair follows only when hardly anybody sells the three (`closer` in `prices/src/overlay-service.ts`).

A finished Heart gets **List for** or **Reforge**, never a mere "keep" (`ask` in `prices/src/overlay-service.ts`). Up to the limit it is **Reforge**, also when the price comes from the table or a search was left out to spare the budget. The exception is somebody who asks more than the limit for something like it. Then the cheapest of those offers is the price in the box and the one to list for, and the detail names the source: two live sellers with rolls at least as good, also from other searches of this Heart (`dearerLive`), offers with all four modifiers, or a table sample of the last 12 hours with equal rolls or, if no live search asked for the same modifiers, one where nobody sells within the limit (`upside`). An older or fallen table price is no such offer. There is no advice while a pause runs and the search goes on by itself, when a modifier or roll was not read, and when a price is missing in the table; the header says which.

When all three options of reveal 4 are clearly cheap by the table and the omen cannot be used, nothing is searched (`sure`). Clearly cheap (`clearlyCheap`) means below 60% of the limit, prices younger than four days for all pairs that matter, no expensive modifier, no three rolls in the top quarter (modifiers with only two possible values do not count) and no quote above those 60%, also not one from the last day.

Two modifiers that strengthen each other (`belong` in `prices/src/heart-table.ts`) are never called cheap while they have no price, whatever their tier: Thorns Armour + Thorns Crit counted as 10 chaos and sell from 3 divines. The server prices all of these pairs. Where one is missing, the overlay searches it live before it says **Reforge** or advises a reroll (`searchUnknown`, at reveal 3 `givenAway`). Without a search left there is no verdict, and the header says "search limit reached". It says the same above a price to list for that only the table knows because a search was left out.

The overlay gives priority to triples with compatible mods. A missing pair elsewhere in the table no longer suppresses a strong candidate. A live search with fewer than 20 matches sets no price. For three wanted modifiers (tier 2 or higher, or expensive) its up to ten cheapest offers are loaded all the same: three sellers above the limit, the second one from 5 divines on, replace **Reforge** and the omen's reroll by **List for** with the price of the cheapest, and a lower **List for** as well when that is at least twice the price of every option (`rare` in `prices/src/overlay-service.ts`). When two sellers with rolls at least as good ask about the same, the cheaper of them is the price instead, by the same rule as below (`priceForRolls`). With fewer than two such sellers among the ten cheapest, the next page is loaded, if fetch capacity allows and this Heart had no extra page yet. Otherwise no fetch is needed. For larger sets, up to one extra page per Heart can resolve seller concentration or missing comparable rolls if fetch capacity allows. The same search ID is reused. The existing time windows, reserves and rest policy still apply.

When the leading option is worth 2 divines or more and each of its modifiers is expensive, fits the others or is wanted and has a high roll or only one possible roll (such as +1% to a maximum resistance), one more search asks for all four, if the budget allows (`worthFourSearch`). Two sellers within 25% raise the price, three above three times the estimate. Of two that are far apart the cheaper one is the price to list for, and the header shows the range.

The green frame goes to the highest number on the screen in every reveal (`choose` in `prices/src/heart-fit.ts`). Only options that show the same number are decided by what fits, demand and the other rules. The exception is a bad fit: it loses to an option that is no bad fit, at most a tenth lower and has no lower chance.

In every average, for reveals 1 to 3 and for the omen, a finished Heart up to the reforge limit counts as 10 chaos (`kept` in `prices/src/heart-advice.ts`), like the brown part of the bar. Between options with the same average on the screen, the average with those Hearts at their price (`asPriced`) decides where it is more than 10% higher, but never against the chance on the screen.

The omen's reroll is advised when the best option is more than 10% below what another try brings on average (`rerolls`). Live prices of the open Heart replace the table in that average too. At reveal 4 an option up to the reforge limit has nothing to lose: there it counts as 10 chaos as well, and any lead of the average is enough. When the first search asks for three modifiers that hardly anybody sells, the same option is searched with another third one before the reroll is advised (`unanswered`): until then its price is only the old one from the table.

At reveal 4 with the omen's button seen, each option shows how likely the best of three new ones is worth more (`improves`), by the same prices as the average. Everything up to the reforge limit counts as equal, so another Heart to reforge is no improvement. Without prices for more than half of the pairs that matter there is no percentage. The box beside the button (`retry`) has the average that decides on the advice and a bar divided at the reforge limit and just above the best option, or at the next goal if that one is reforged as well. Below it stands the best possible roll (`top` in `omenValue`). Without the button there is no box.

If the overlay was started again after the word on the omen, the average is worked out when the button is seen (`forgotten`).

The price of a Heart is the third-cheapest independent offer with a relaxed roll filter. If two sellers ask about the same for rolls at least as good, the cheaper of them counts instead, up to three times that price (`priceForRolls` in `prices/src/heart-advice.ts`). Beyond that, three sellers must agree within 25% of the cheapest comparable offer, with a top-decile demanded roll or all four mods matched. A roll of 2 in a range of 1 to 2 is asked for as it is from the first search on, if the table knows enough offers, because a tenth lower would be 1 and half the roll (`filters`). If the price in front is 5 divine or more, or the Heart has such a 2 beside loaded offers with 1, and it comes from lower rolls, while not every offer was loaded, one optional search asks for the exact rolls (`hidesEquals`). Three sellers there set the price at the cheapest of them, again up to three times the first price (`priceAmongEquals`). The ten-minute search cache retains all parsed Heart stats. A stricter filter can be answered locally only for the same stats when every offer was loaded and every relevant value was read.

The server sample can include up to two additional stat IDs with rolls. Four-mod matches within one anonymous sample give a price to list for instead of a reforge. For forecasts, a roll in the top quarter and two agreeing comparable asks within twelve hours can contribute half the observed premium, capped at 50% of the starting quote. Live prices are never adjusted by this forecast. The ranges in `heart-pool.ts` come from [PoE2DB](https://poe2db.tw/us/Heart_of_the_Well).

The measuring stand plays made-up Hearts through the real price logic against a made-up market and counts searches, breaks and lost value. The prices start from the table of the server; what that table does not know is made up in proportion, so the numbers compare two versions and say little about the real market:

```
cd prices
npm run play -- --hearts 300 --base main --server-hours 10
```

`--base` plays the same Hearts with the code of that commit, `--server-hours` lets each version fill the table by its own rules first, `--log` plays the reveals of an `overlay-log.jsonl`.

For a continuous replay of the logged timings, first three picks, actual roll text and observed rerolls, use the following command. The fourth recommendation remains free to change. Provide a saved table response to run completely offline.

```
npm run play -- --recorded --log overlay-log.jsonl --table table.json --base v0.1.24
```

The simulator uses modeled rival offers, roll premiums, missing prices and an assumed exchange rate. It does not reconstruct historical supply or actual sales. The retained value counts held Hearts as inventory at modeled value. Compare wrong reforges, review volume, searches, fetches and pauses alongside that upper bound.

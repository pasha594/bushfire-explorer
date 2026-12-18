# Bushfire Map

A live map of bushfires across Australia, modelled on [fires.cornea.is](https://fires.cornea.is/). It has a national map with a ranked list of fires, a page for each state, and a page for each fire. Fire pages show the official warning, perimeter, nearby satellite hotspots, weather, air quality, fire danger rating and vegetation.

**Live site:** https://bushfiremap.com

The app is static files on GitHub Pages, with no server or API keys. Each visitor's browser fetches the agencies' public feeds directly and refreshes them every 1–5 minutes. A scheduled GitHub Actions build also writes a real page for each NSW and Queensland fire, bakes each state's satellite hotspot count and the NSW and ACT fire danger ratings and Total Fire Bans into the pages, and draws their share images, so search engines and link previews can see them. (The site was called Bushfire Explorer until December 2026.)

## Pages and URLs

| URL | Page |
| --- | --- |
| `/` | National map |
| `/fires-near-me/` | Fires near a location or town; before a place is chosen, the current warnings and the official warning sources by state |
| `/warnings/` | Every current bushfire warning in Australia, and what each warning level means |
| `/nsw/`, `/vic/`, `/qld/`, `/sa/`, `/wa/`, `/tas/`, `/nt/`, `/act/` | State and territory maps, with hand-written state facts (`tools/state-text.mjs`) |
| `/disclaimer/` | Disclaimer, with the official sources and information lines by state |
| `/nsw/fire/{name}-{id}/`, `/qld/fire/{name}-{id}/` | A NSW or Queensland fire's own page, e.g. `/nsw/fire/beecroft-weapons-range-beecroft-peninsula-685889/` |
| `/#/fire/{id}`, `/#/warning/{id}` | Fires in other states, and warnings (in-page routes on the home page) |

Old `#/state/xx` links redirect to `/xx/` in the browser, and `#/fire/{id}` links to the fire's own page when it has one.

### Fire pages

Fire pages follow the SEO audit's P3 lifecycle (items A2 and P3, decision 12 option a):

- **Which fires:** NSW and Queensland only, the two states whose feeds the audit rates as republishable. NSW comes from the RFS feeds the app uses; Queensland from Queensland Fire Department's open-data feed (CC BY 4.0), not the ArcGIS layers the app reads. Planned burns and incidents without a stable agency id get no page.
- **Indexed:** a fire's page is indexed once the fire shows it matters, so it is usually known to search engines before the fire escalates: 100 ha or more, or listed for 24 hours and still not under control (major fires always). An Advice warning alone doesn't count, since the RFS puts one on about two in three NSW fires, most under a hectare and gone within the hour; Google declined to index those pages when they were in the sitemap (4–14 December 2026). Indexed fires go in the sitemap with the time their facts last changed and get their own share image. Other fire pages carry `noindex, follow`.
- **Major:** Watch and Act or Emergency Warning, or 1,000 ha within 50 km of a town of 200 or more people (ABS). Major fires are named on the home page and their pages are kept for good.
- **Ended:** a fire the agency stops listing (two fetches in a row, at least 30 minutes) keeps a summary page: first and last listed, highest warning and largest size. Ended fires that were never major are removed after 30 days, and their address then returns 404; `404.html` sends visitors to the live map's view of that fire.
- **Titles:** a fire's title names the place people search for it by: its NSW council area ("Wedderburn Rd, St Helens Park bushfire, Campbelltown NSW"), or the nearest ABS town when the council name isn't a place people search or the feed has none (Queensland).
- **Renamed:** an indexed fire keeps its address, and only its title and heading follow the agency's new name. A fire renamed before it is indexed moves to a new address, and the old one keeps a redirect stub.
- **Stale feed:** if a feed hasn't been received for an hour, its fire pages say the data is unavailable and point to the agency.

The build's log lives on the live site (`/data/fires.json`), and each run reads it back, so nothing is committed. `/data/pages.json` tells the app which fires have a page.

## Files

| File | Purpose |
| --- | --- |
| `src/app.js`, `src/app.css` | The app: data adapters, map, views and router |
| `templates/page.html` | Page shell shared by every page |
| `src/skins/public-notice.css` | The "Public Notice" look for the skin test (below). The build appends it to `app.css`; its rules apply only when the page's first script puts `class="pn"` on `<html>` |
| `tools/state-text.mjs` | Hand-written text for each state page, from facts checked on the agencies' own pages; re-check before each season |
| `tools/share-images.mjs` | Draws the 1200 × 630 share images (home, states, indexed fires) with `@resvg/resvg-js`; `--brand` redraws `public/assets/og-image.png` |
| `tools/data/states.json` | Simplified state outlines for the share images (ABS ASGS 2021, CC BY 4.0) |
| `tools/build.mjs` | Builds the site into `dist/`: copies `public/`, minifies `src/app.js` (with a source map beside it) and `src/app.css`, and generates the home page, `/fires-near-me/`, the state pages, the disclaimer page, the fire pages, the share images and `sitemap.xml` from the template. The section of each page marked `data-keep` stays in the page after the app starts |
| `tools/snapshot.mjs` | Fetches the NSW and Queensland fire feeds, merges them into the previous log read from the live site, adds satellite hotspot counts by state (DEA Hotspots) and the NSW and ACT fire danger ratings and Total Fire Bans, keeps a "last changed" time per home and state page, and writes `snapshot/fires.json` (and `snapshot/hotspots.json` for the share images) for the build. Runs the app's own NSW adapter and hotspot loader in Node, so ids and counts match the app |
| `tools/fire-pages.mjs` | Turns the snapshot into fire pages, the fire lists on the state and home pages, and the sitemap entries |
| `package.json` | Three build dependencies: `@xmldom/xmldom` (an XML parser, for the NSW feeds in Node), `@resvg/resvg-js` (SVG to PNG, for the share images) and `esbuild` (minifies `app.js` and `app.css`). The site itself has no dependencies |
| `tools/towns.mjs` | Writes `public/data/towns.json`, the town names drawn over the satellite map: every ABS Urban Centre and Locality (2021 census) of 200+ people, capitals first. Committed; re-run when ABS publishes the 2026 census towns |
| `public/` | Files published as they are: `404.html`, `robots.txt`, `CNAME`, icons and link-preview image (`assets/`), `manifest.webmanifest`, the satellite map's town names (`data/towns.json`), Leaflet 1.9.4, MapLibre GL and its Leaflet bridge (`lib/`), and the IndexNow key file (lets the site notify Bing and other engines of changed URLs) |
| `.github/workflows/pages.yml` | Builds on every push and pull request, and when `refresh.yml` starts it; deploys `dist/` to GitHub Pages from `main`, then submits pages whose text changed to IndexNow |
| `.github/workflows/refresh.yml` | Starts `pages.yml` every 15 minutes: each run starts a build, waits about 14 minutes, then starts its own next run. A push to `main` or its hourly cron restarts it if it stops |
| `.github/workflows/keepalive.yml` | Once a month, an empty commit on the `keepalive` branch, because GitHub turns off a public repository's workflows after 60 days without activity |
| `tools/indexnow.mjs` | IndexNow diff and submit (tells Bing and other engines, not Google, which pages changed) |

### Build and deploy

GitHub Actions builds and deploys the site on every push to `main`, and every 15 minutes to refresh the fire pages. GitHub's own cron skipped almost every 15-minute run (it ran every 5 to 10 hours), so `refresh.yml` keeps the cadence itself: each run starts a build, waits about 14 minutes and starts its next run, using a `workflow_dispatch` made with the repository's `GITHUB_TOKEN`. To pause the refresh, disable "Refresh fire pages every 15 minutes" in the Actions tab. Only `dist/` is published, and it isn't committed. The build needs Node.js and `npm ci`, and gives `app.js` and `app.css` a new version in every page when they change, so browsers fetch the new copies.

GitHub Pages must be set to deploy from GitHub Actions: **Settings → Pages → Build and deployment → Source: GitHub Actions**.

> **Not for safety-of-life decisions.** This site compiles official feeds automatically. Data may be delayed or incomplete. Always follow advice from your state fire agency and emergency broadcaster. In an emergency call **000**.

## Look

The site is light by default. `?theme=dark` previews a dark version in that browser tab (`?theme=light` ends it); there is no theme switch on the page. Colour is kept for what it means on a fire map: Australian Warning System levels, fire danger ratings, fire status (red, amber, green, grey, violet, each at least 4.5:1 against the cards) and hotspot age. The brand accent is the ember of the pin-and-flame logo. The map layer menu is a button and listbox (`layerMenu` in `src/app.js`), and Satellite/Map is a button on the map itself.

## Skin test

An A/B test of today's look against the "Public Notice" look (option 01 of the design review), measured in PostHog as the experiment `site-skin` with variants `control` and `public-notice`.

**Status: off since 11 Dec 2026.** `SPLIT` is `0`, so everyone sees today's look; it ran 9–11 Dec without a PostHog experiment being set up. The skin still works as a preview (`?skin=public-notice`). To run the test again, set `SPLIT` back to `0.5`. Visitors who were assigned earlier keep their saved arm.

- **Assignment:** the first script in `templates/page.html` puts each new visitor on bushfiremap.com in one arm at random, before the page paints, and saves it in the browser (`auf-skin`), so the visitor keeps the same look on every page and visit. People who had visited before the test began (a PostHog cookie or saved site settings) keep today's look and aren't counted. Localhost never assigns anyone.
- **Reporting:** every PostHog event carries `$feature/site-skin`, and `skin_exposed` (once per page load) is the experiment's exposure event. The experiment's own feature flag isn't read by the site.
- **Preview:** add `?skin=public-notice` or `?skin=control` to any URL to see that look in the current tab (`?skin=off` ends it). Previews are never counted or assigned.
- **Ending it:** set `SPLIT` to `0` in that script and everyone gets today's look. To ship or drop the look for good, remove `src/skins/public-notice.css`, the line in `tools/build.mjs` that appends it, the two skin scripts and the `zero-strip` line in the template, and the code marked "skin test" in `src/app.js`.

## Data sources

| Data | Source |
| --- | --- |
| Incidents and warnings | NSW Rural Fire Service · VicEmergency (CFA, DEECA, FRV) · Queensland Fire Department and Queensland Parks and Wildlife Service · SA Country Fire Service · Emergency WA (DFES) and WA Department of Biodiversity, Conservation and Attractions · Tasmania Fire Service and theLIST · ACT Emergency Services Agency |
| Fire perimeters | State agencies and Geoscience Australia, Near Real-Time Bushfire Extents (Digital Atlas of Australia) |
| Satellite hotspots | Geoscience Australia, DEA Hotspots (fallback: NASA FIRMS) · burnt areas in northern Australia: NAFI, Charles Darwin University |
| Fire danger ratings | Australian Fire Danger Rating System, Bureau of Meteorology data via Esri Australia · state Total Fire Ban feeds |
| Weather and air quality | [Open-Meteo](https://open-meteo.com) (CC BY 4.0), including CAMS air quality |
| Map overlays | Rain radar: [RainViewer](https://www.rainviewer.com/api.html) (Bureau of Meteorology radars) · smoke: Himawari-9 visible imagery (JMA) from [NASA GIBS](https://www.earthdata.nasa.gov/engage/open-data-services-software/earthdata-developer-portal/gibs-api) · wind: [Open-Meteo](https://open-meteo.com) (CC BY 4.0) |
| Location context and map search | Australian Bureau of Statistics (ASGS, including suburbs and localities and postcode areas for the map search box, and urban centres for fire pages' nearest town), NVIS vegetation and CAPAD protected areas (DCCEEW) |
| Fire pages | NSW RFS feeds; [Queensland Fire Department current bushfire incidents](https://www.data.qld.gov.au/dataset/queensland-fire-and-rescue-current-bushfire-incidents) (open data, CC BY 4.0) |
| Base map | [OpenFreeMap](https://openfreemap.org) (© OpenMapTiles, data © OpenStreetMap contributors), shaded relief from AWS Terrain Tiles (Mapzen); satellite view: [EOxCloudless](https://cloudless.eox.at) 2025 by EOX IT Services GmbH (contains modified Copernicus Sentinel data; CC BY-NC-SA 4.0), with town names from ABS Urban Centres and Localities 2021 (CC BY 4.0) |

Most data is licensed CC BY 4.0. Some sources (SA CFS, Emergency WA, DBCA, EOxCloudless satellite imagery) carry non-commercial or no-derivatives terms. The site is non-commercial and shows agency warning text unaltered. The NT doesn't publish a reusable incident feed, so NT fires appear as satellite hotspots and NAFI burnt areas only.

## Run locally

Install the build dependency once, take a fire snapshot (optional: without one the build leaves out the fire pages), build the site, then serve `dist/` over HTTP rather than opening the files directly:

```bash
npm ci
```

```bash
node tools/snapshot.mjs
```

```bash
node tools/build.mjs
```

```bash
python3 -m http.server 8765 -d dist
```

Then open http://localhost:8765 (or http://localhost:8765/nsw/ for a state page).

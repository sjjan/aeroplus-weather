# AeroPlus Weather

Web version (PWA) of the AeroPlus Aviation Weather iOS app, for iPad and iPhone.

- **Map:** every METAR station as a coloured dot, same images, colours and limits as the iOS app (green VFR, blue marginal VFR, yellow IFR, orange intensive IFR, red very intensive IFR, grey no data). Tap a dot for details.
- **Layers:** rain radar with animation (RainViewer); satellite precipitation, infrared, cloud top height and MTG lightning (EUMETSAT, Europe and Africa); winds aloft at FL050–FL300 (Open-Meteo).
- **Airport:** decoded METAR, nearby stations, model forecast for the next 24 h (clearly marked: not a TAF), vertical temperature/dew point profile with cloud layers, freezing level and icing risk.
- **Airports tab:** favourites with their current METAR.
- **SAT mode:** for satellite connections — no map tiles or images, METARs only for the visible area.

The iOS app used the AeroPlus weather server (`meteo.aeroplus.nl`, plain http, no CORS), which a web app can't call. Official TAFs and SIGMETs need that server (or aviationweather.gov) through a pass-through in the AeroPlus (Servoy) API; that is the next step.

Data sources: metar.vatsim.net, RainViewer, EUMETSAT View, Open-Meteo, OpenStreetMap, OurAirports (`stations.json`).

Release: bump `APP_VERSION` in `index.html` **and** `CACHE_VERSION` in `sw.js`.

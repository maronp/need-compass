# Need Compass — HANDOVER.md

**Állapot:** Publikus GitHub repository és GitHub Pages aktív, BORD jelzések eltávolítva.  
**Utolsó módosítás:** 2026-12-13  
**GitHub repository:** https://github.com/maronp/need-compass  
**Élő alkalmazás (HTTPS):** https://maronp.github.io/need-compass/  
**Google Drive mappa:** `Crafting Table G / Need Compass` (`1S9KSw-A5ILmybBTXqPRIKazx0WZDo-kj`)

## Mit csinál
Telefonra tervezett, térkép nélküli gyalogos iránytű. A beírt kulcsszó alapján megkeresi a legközelebbi, éppen nyitva lévő helyet (`Place.searchByText`, `isOpenNow: true`), gyalogos útvonalat tervez (`Route.computeRoutes`, `WALKING`), és egyetlen iránytűvel mutatja, merre kell sétálni. Ha a felhasználó 18 méternél jobban letér az útvonalról vagy tovább sétál, automatikusan újratervez és visszafordít.

## Fájlok (`program/`)
- `index.html` – mobil felület (kereső, kis nagyító gomb találat után, nagy iránytű, Beállítások modal)
- `style.css` – letisztult, fekete-fehér arculat (`#000000`, `#FFFFFF`, `#EBEBEB`, `#FF4D00`, `Inter`)
- `app.js` – GPS követés, telefonos tájoló (`DeviceOrientationEvent`), Google Maps Places + Routes JS API logika
- `README.md` – GitHub Pages telepítési és Maps Demo Key igénylési útmutató

## Nyitott pontok / élő teszt
- Valós telefonon a https://maronp.github.io/need-compass/ címen szükséges kipróbálni a GPS-t és az iránytű szenzort.
- A Google Maps API kulcs csak a böngésző `localStorage`-ában (Beállítások ablakban vagy egyszeri `#key=...` URL-hash megnyitással) tárolódik, nem kerül a kódba.

# Need Compass — HANDOVER.md

**Állapot:** Első működőképes verzió elkészült (statikus webalkalmazás GitHub Pages-re).  
**Utolsó módosítás:** 2026-12-12

## Mit csinál
Telefonra tervezett, térkép nélküli gyalogos iránytű. A beírt kulcsszó alapján megkeresi a legközelebbi, éppen nyitva lévő helyet (`Place.searchByText`, `isOpenNow: true`), gyalogos útvonalat tervez (`Route.computeRoutes`, `WALKING`), és egyetlen iránytűvel mutatja, merre kell sétálni. Ha a felhasználó 18 méternél jobban letér az útvonalról vagy tovább sétál, automatikusan újratervez és visszafordít.

## Fájlok (`program/`)
- `index.html` – mobil felület (kereső, kis nagyító gomb találat után, nagy iránytű, Beállítások modal)
- `style.css` – BORD Strike Team arculat (`#000000`, `#FFFFFF`, `#EBEBEB`, `#FF4D00`, `Inter`)
- `app.js` – GPS követés, telefonos tájoló (`DeviceOrientationEvent`), Google Maps Places + Routes JS API logika
- `README.md` – GitHub Pages telepítési és Maps Demo Key igénylési útmutató

## Nyitott pontok / élő teszt
- Valós telefonon, HTTPS-en (GitHub Pages) szükséges kipróbálni a GPS-t és az iránytű szenzort.
- API kulcsot a felületen a Beállítások ablakban kell megadni (`localStorage`-ban tárolódik, nincs a kódban).

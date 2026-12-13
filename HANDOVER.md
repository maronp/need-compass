# Need Compass — HANDOVER.md

**Állapot:** Publikus GitHub repository és GitHub Pages aktív (`v2` javított navigáció).  
**Utolsó módosítás:** 2026-12-13  
**GitHub repository:** https://github.com/maronp/need-compass  
**Élő alkalmazás (HTTPS):** https://maronp.github.io/need-compass/  
**Google Drive mappa:** `Crafting Table G / Need Compass` (`1S9KSw-A5ILmybBTXqPRIKazx0WZDo-kj`)

## Mit csinál
Telefonra tervezett, térkép nélküli gyalogos iránytű. A beírt kulcsszó alapján megkeresi a legközelebbi, éppen nyitva lévő helyet (`Place.searchByText`, `isOpenNow: true`, valós távolság szerinti rendezéssel), gyalogos útvonalat tervez (`Route.computeRoutes`, `WALKING`, `HIGH_QUALITY` polyline), és egyetlen iránytűvel mutatja, merre kell sétálni.

## Főbb technikai megoldások (`app.js`)
- **Szakaszra vetítés (`analyzePositionOnRoute`):** helyi méter-vetítéssel kiszámítja a pontos merőleges távolságot az útvonal szakaszaitól, így egyenes utcán sem ugrik a táv és nem okoz hamis újratervezést.
- **3D dőléskompenzált tájoló (`computeAbsoluteCompassHeading`):** kézben tartott, megdöntött telefonnál és különböző képernyőtájolásoknál is pontos abszolút északi irányt ad, körkörös EMA simítással (`smoothHeading`) és iOS gesztus alapú engedélykéréssel.
- **Stabil újratervezés (`maybeReroute`):** szűri a gyenge GPS-méréseket (`> 30 m` pontatlanság), az indulási pozíció közelében állva nem tervez újra, és 2 egymást követő letérés (`> 18 m`) vagy `>= 30 m` pontos eltérés után tervez újra 10 másodperces hűlési idővel.

## Fájlok (`program/`)
- `index.html` – mobil felület (`?v=2` cache-busting, nagyító gomb találat után, nagy iránytű, szenzor-státusz, Beállítások modal)
- `style.css` – letisztult, sötét fekete-fehér arculat (`#000000`, `#FFFFFF`, `#1C1C1C`, `#FF4D00`, `Inter`)
- `app.js` – GPS követés, 3D dőléskompenzált tájoló, Google Maps Places + Routes JS API logika, Node-ban futtatható tiszta számítási exportokkal
- `README.md` – GitHub Pages telepítési és Maps Demo Key igénylési útmutató

## Nyitott pontok / élő teszt
- Valós telefonon a https://maronp.github.io/need-compass/ címen szükséges kipróbálni a GPS-t és az iránytű szenzort.
- A Google Maps API kulcs csak a böngésző `localStorage`-ában (Beállítások ablakban vagy egyszeri `#key=...` URL-hash megnyitással) tárolódik, nem kerül a kódban tárolásra.

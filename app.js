'use strict';

const STORAGE_KEY_API = 'need_compass_gmaps_key';
const REROUTE_THRESHOLD_METERS = 18; // 15-20 m közötti automatikus újratervezési határ
const REROUTE_COOLDOWN_MS = 6000;
const LOOKAHEAD_METERS = 12;
const ARRIVAL_METERS = 12;

const els = {
  searchPanel: document.getElementById('search-panel'),
  searchForm: document.getElementById('search-form'),
  searchInput: document.getElementById('search-input'),
  searchSubmit: document.getElementById('btn-search-submit'),
  searchStatus: document.getElementById('search-status'),
  btnSearchToggle: document.getElementById('btn-search-toggle'),
  btnSettingsToggle: document.getElementById('btn-settings-toggle'),
  compassPanel: document.getElementById('compass-panel'),
  compassNeedle: document.getElementById('compass-needle'),
  metricDistance: document.getElementById('metric-distance'),
  metricPlace: document.getElementById('metric-place'),
  metricRecalc: document.getElementById('metric-recalc'),
  btnSensorEnable: document.getElementById('btn-sensor-enable'),
  btnStop: document.getElementById('btn-stop'),
  settingsDialog: document.getElementById('settings-dialog'),
  btnSettingsClose: document.getElementById('btn-settings-close'),
  apiKeyInput: document.getElementById('api-key-input'),
  btnSaveKey: document.getElementById('btn-save-key'),
  btnClearKey: document.getElementById('btn-clear-key'),
};

const state = {
  mapsLoaded: false,
  mapsPromise: null,
  watchId: null,
  userPos: null,
  targetPlace: null, // { name, location: { lat, lng } }
  routePath: [],     // [{ lat, lng }, ...]
  routeDurationMs: 0,
  routeTotalMeters: 0,
  deviceHeading: null,
  needleContinuousDeg: 0,
  lastRerouteAt: 0,
  isRerouting: false,
  sensorActive: false,
};

// --- Segédfüggvények (geodézia) ---

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

function toDeg(rad) {
  return (rad * 180) / Math.PI;
}

function haversineMeters(a, b) {
  const R = 6371000;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function bearingDeg(from, to) {
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);
  const dLng = toRad(to.lng - from.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

function formatDistanceAndTime(meters) {
  const rounded = Math.max(0, Math.round(meters));
  const distText =
    rounded >= 1000
      ? `${(rounded / 1000).toFixed(1).replace('.', ',')} km`
      : `${rounded} m`;
  const minutes = Math.max(1, Math.round(rounded / 75));
  return rounded <= ARRIVAL_METERS
    ? 'Megérkeztél · 0 m'
    : `${distText} · ${minutes} perc`;
}

// --- Google Maps JS API betöltése ---

function getApiKey() {
  return (localStorage.getItem(STORAGE_KEY_API) || '').trim();
}

function loadGoogleMaps() {
  const key = getApiKey();
  if (!key) {
    return Promise.reject(new Error('Nincs megadva Google Maps API kulcs.'));
  }
  if (state.mapsLoaded && window.google?.maps?.importLibrary) {
    return Promise.resolve();
  }
  if (state.mapsPromise) {
    return state.mapsPromise;
  }

  state.mapsPromise = new Promise((resolve, reject) => {
    const existing = document.getElementById('gmaps-script');
    if (existing) existing.remove();

    window.__gmapsReady = () => {
      delete window.__gmapsReady;
      state.mapsLoaded = true;
      resolve();
    };

    const script = document.createElement('script');
    script.id = 'gmaps-script';
    script.async = true;
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(
      key
    )}&loading=async&libraries=places,routes,core&language=hu&region=hu&callback=__gmapsReady`;
    script.onerror = () => {
      delete window.__gmapsReady;
      state.mapsPromise = null;
      reject(new Error('A Google Maps nem tölthető be. Ellenőrizd a kulcsot.'));
    };
    document.head.appendChild(script);
  });

  return state.mapsPromise;
}

// --- Keresés és útvonaltervezés ---

function setStatus(text, isError = false) {
  els.searchStatus.textContent = text;
  els.searchStatus.classList.toggle('error', isError);
}

function getCurrentPositionOnce() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('A böngésző nem támogatja a helymeghatározást.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        resolve({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          heading: pos.coords.heading,
        }),
      () =>
        reject(
          new Error('Helymeghatározás sikertelen. Engedélyezd a GPS-t HTTPS-en.')
        ),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 5000 }
    );
  });
}

async function computeWalkingRoute(origin, destination) {
  const { Route } = await google.maps.importLibrary('routes');
  const { routes } = await Route.computeRoutes({
    origin,
    destination,
    travelMode: 'WALKING',
    fields: ['path', 'distanceMeters', 'durationMillis'],
  });

  if (!routes || !routes.length || !routes[0].path?.length) {
    throw new Error('Nem található gyalogos útvonal.');
  }

  const route = routes[0];
  state.routePath = route.path.map((pt) => ({
    lat: typeof pt.lat === 'function' ? pt.lat() : pt.lat,
    lng: typeof pt.lng === 'function' ? pt.lng() : pt.lng,
  }));
  state.routeTotalMeters = route.distanceMeters || 0;
  state.routeDurationMs = route.durationMillis || 0;
}

async function findNearestOpenPlace(query) {
  const trimmed = query.trim();
  if (!trimmed) return;

  if (!getApiKey()) {
    setStatus('Először add meg a Google Maps API kulcsot a beállításokban.', true);
    els.settingsDialog.showModal();
    return;
  }

  els.searchSubmit.disabled = true;
  setStatus('Helyzet lekérése...');

  try {
    await loadGoogleMaps();
    const pos = await getCurrentPositionOnce();
    state.userPos = pos;

    setStatus('Legközelebbi nyitva lévő hely keresése...');
    const { Place } = await google.maps.importLibrary('places');

    const { places } = await Place.searchByText({
      textQuery: trimmed,
      fields: ['displayName', 'location', 'businessStatus'],
      locationBias: { center: { lat: pos.lat, lng: pos.lng }, radius: 5000 },
      isOpenNow: true,
      rankPreference: 'DISTANCE',
      language: 'hu',
      region: 'hu',
      maxResultCount: 5,
    });

    if (!places || !places.length) {
      setStatus('Nincs nyitva lévő találat a közelben.', true);
      return;
    }

    const chosen = places[0];
    const destLoc = chosen.location;
    const destLatLng = {
      lat: typeof destLoc.lat === 'function' ? destLoc.lat() : destLoc.lat,
      lng: typeof destLoc.lng === 'function' ? destLoc.lng() : destLoc.lng,
    };

    state.targetPlace = {
      name: chosen.displayName || trimmed,
      location: destLatLng,
    };

    setStatus('Gyalogos útvonal tervezése...');
    await computeWalkingRoute(
      { lat: pos.lat, lng: pos.lng },
      state.targetPlace.location
    );

    setStatus('');
    showCompassView();
    startTracking();
  } catch (err) {
    setStatus(err.message || 'Hiba történt a keresés során.', true);
  } finally {
    els.searchSubmit.disabled = false;
  }
}

// --- Nézetváltás (találat után kereső eltűnik, csak nagyító marad) ---

function showCompassView() {
  els.searchPanel.hidden = true;
  els.compassPanel.hidden = false;
  els.btnSearchToggle.hidden = false;
  els.btnSearchToggle.setAttribute('aria-expanded', 'false');
  els.metricPlace.textContent = state.targetPlace?.name || '';
  updateCompassUI();
}

function showSearchView() {
  els.searchPanel.hidden = false;
  els.compassPanel.hidden = true;
  els.btnSearchToggle.hidden = true;
  els.btnSearchToggle.setAttribute('aria-expanded', 'true');
  els.searchInput.focus();
}

function stopNavigation() {
  if (state.watchId !== null) {
    navigator.geolocation.clearWatch(state.watchId);
    state.watchId = null;
  }
  state.targetPlace = null;
  state.routePath = [];
  els.metricRecalc.hidden = true;
  showSearchView();
}

// --- Útvonalkövetés és iránytű számítás ---

function analyzePositionOnRoute(pos, path) {
  let closestIdx = 0;
  let minDist = Infinity;

  for (let i = 0; i < path.length; i++) {
    const d = haversineMeters(pos, path[i]);
    if (d < minDist) {
      minDist = d;
      closestIdx = i;
    }
  }

  // Hátralévő távolság a path mentén
  let remainingMeters = haversineMeters(pos, path[closestIdx]);
  for (let i = closestIdx; i < path.length - 1; i++) {
    remainingMeters += haversineMeters(path[i], path[i + 1]);
  }

  // Előre mutató célpont keresése (legalább LOOKAHEAD_METERS távolságra)
  let aimPoint = path[path.length - 1];
  let walkedAhead = 0;
  for (let i = closestIdx; i < path.length - 1; i++) {
    walkedAhead += haversineMeters(path[i], path[i + 1]);
    if (walkedAhead >= LOOKAHEAD_METERS) {
      aimPoint = path[i + 1];
      break;
    }
  }

  return { minDist, remainingMeters, aimPoint };
}

async function maybeReroute(pos, minDistFromPath) {
  if (
    minDistFromPath <= REROUTE_THRESHOLD_METERS ||
    state.isRerouting ||
    !state.targetPlace
  ) {
    return;
  }

  const now = Date.now();
  if (now - state.lastRerouteAt < REROUTE_COOLDOWN_MS) return;

  state.isRerouting = true;
  state.lastRerouteAt = now;
  els.metricRecalc.hidden = false;

  try {
    await computeWalkingRoute(
      { lat: pos.lat, lng: pos.lng },
      state.targetPlace.location
    );
  } catch {
    // Ha az újratervezés pillanatnyilag sikertelen, megtartjuk az előző útvonalat
  } finally {
    state.isRerouting = false;
    els.metricRecalc.hidden = true;
    updateCompassUI();
  }
}

function updateCompassUI() {
  if (!state.userPos || !state.targetPlace || !state.routePath.length) return;

  const { minDist, remainingMeters, aimPoint } = analyzePositionOnRoute(
    state.userPos,
    state.routePath
  );

  els.metricDistance.textContent = formatDistanceAndTime(remainingMeters);

  // Ha letértünk 18 m-nél jobban, újratervezünk
  void maybeReroute(state.userPos, minDist);

  // Célirány kiszámítása (ha közel vagyunk, egyenesen a célra mutat)
  const targetPoint =
    remainingMeters <= ARRIVAL_METERS ? state.targetPlace.location : aimPoint;
  const targetBearing = bearingDeg(state.userPos, targetPoint);

  // Ha van telefon tájoló (vagy GPS haladási irány), ahhoz viszonyítjuk a nyilat,
  // így a nyíl "észak" iránya mindig az, amerre sétálni kell.
  const heading =
    state.deviceHeading !== null
      ? state.deviceHeading
      : typeof state.userPos.heading === 'number' &&
          !Number.isNaN(state.userPos.heading)
        ? state.userPos.heading
        : 0;

  const desiredDeg = (targetBearing - heading + 360) % 360;

  // Folytonos forgatás, hogy 359° -> 1° között ne pörögjön vissza a nyíl
  const currentMod = ((state.needleContinuousDeg % 360) + 360) % 360;
  let delta = desiredDeg - currentMod;
  if (delta > 180) delta -= 360;
  if (delta < -180) delta += 360;
  state.needleContinuousDeg += delta;

  els.compassNeedle.setAttribute(
    'transform',
    `rotate(${state.needleContinuousDeg.toFixed(1)} 140 140)`
  );
}

// --- GPS és Iránytű szenzorok ---

function startTracking() {
  if (state.watchId !== null) {
    navigator.geolocation.clearWatch(state.watchId);
  }

  state.watchId = navigator.geolocation.watchPosition(
    (pos) => {
      state.userPos = {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        heading: pos.coords.heading,
      };
      updateCompassUI();
    },
    () => {},
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 10000 }
  );

  initOrientationSensor();
}

function handleOrientation(event) {
  let heading = null;
  if (typeof event.webkitCompassHeading === 'number') {
    // iOS Safari: 0 = észak, óramutatóval egyező
    heading = event.webkitCompassHeading;
  } else if (event.absolute === true && typeof event.alpha === 'number') {
    // Android Chrome absolute
    heading = (360 - event.alpha) % 360;
  } else if (typeof event.alpha === 'number' && state.deviceHeading === null) {
    heading = (360 - event.alpha) % 360;
  }

  if (heading !== null && !Number.isNaN(heading)) {
    state.deviceHeading = heading;
    updateCompassUI();
  }
}

function initOrientationSensor() {
  if (state.sensorActive) return;

  if (
    typeof DeviceOrientationEvent !== 'undefined' &&
    typeof DeviceOrientationEvent.requestPermission === 'function'
  ) {
    els.btnSensorEnable.hidden = false;
    return;
  }

  window.addEventListener('deviceorientationabsolute', handleOrientation, true);
  window.addEventListener('deviceorientation', handleOrientation, true);
  state.sensorActive = true;
}

async function requestIosSensorPermission() {
  try {
    const res = await DeviceOrientationEvent.requestPermission();
    if (res === 'granted') {
      window.addEventListener('deviceorientation', handleOrientation, true);
      state.sensorActive = true;
      els.btnSensorEnable.hidden = true;
    }
  } catch {
    // Felhasználó elutasította
  }
}

// --- Eseménykezelők ---

els.searchForm.addEventListener('submit', (e) => {
  e.preventDefault();
  void findNearestOpenPlace(els.searchInput.value);
});

document.querySelectorAll('.chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    const q = chip.getAttribute('data-query') || '';
    els.searchInput.value = q;
    void findNearestOpenPlace(q);
  });
});

els.btnSearchToggle.addEventListener('click', () => {
  if (els.searchPanel.hidden) {
    els.searchPanel.hidden = false;
    els.compassPanel.hidden = true;
    els.btnSearchToggle.setAttribute('aria-expanded', 'true');
    els.searchInput.focus();
  } else if (state.targetPlace) {
    showCompassView();
  }
});

els.btnStop.addEventListener('click', stopNavigation);
els.btnSensorEnable.addEventListener('click', () => {
  void requestIosSensorPermission();
});

els.btnSettingsToggle.addEventListener('click', () => {
  els.apiKeyInput.value = getApiKey();
  els.settingsDialog.showModal();
});

els.btnSettingsClose.addEventListener('click', () => {
  els.settingsDialog.close();
});

els.btnSaveKey.addEventListener('click', () => {
  const val = els.apiKeyInput.value.trim();
  if (val) {
    localStorage.setItem(STORAGE_KEY_API, val);
    state.mapsLoaded = false;
    state.mapsPromise = null;
    setStatus('');
  }
  els.settingsDialog.close();
});

els.btnClearKey.addEventListener('click', () => {
  localStorage.removeItem(STORAGE_KEY_API);
  els.apiKeyInput.value = '';
  state.mapsLoaded = false;
  state.mapsPromise = null;
});

function initKeyFromHash() {
  if (!window.location.hash || !window.location.hash.startsWith('#key=')) return;
  try {
    const val = decodeURIComponent(window.location.hash.slice(5)).trim();
    if (val) {
      localStorage.setItem(STORAGE_KEY_API, val);
      state.mapsLoaded = false;
      state.mapsPromise = null;
    }
  } catch {
    // Érvénytelen kulcsformátum az URL-ben
  }
  history.replaceState(null, '', window.location.pathname + window.location.search);
}

initKeyFromHash();

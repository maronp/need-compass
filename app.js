'use strict';

const STORAGE_KEY_API = 'need_compass_gmaps_key';
const REROUTE_THRESHOLD_METERS = 18; // 15–20 m közötti automatikus újratervezési határ
const REROUTE_COOLDOWN_MS = 10000;
const REROUTE_MIN_MOVE_FROM_ORIGIN_METERS = 12;
const REROUTE_CONFIRM_COUNT = 2;
const MAX_ACCEPTABLE_GPS_ACCURACY = 55;
const MAX_REROUTE_GPS_ACCURACY = 30;
const LOOKAHEAD_METERS = 15;
const ARRIVAL_METERS = 12;
const HEADING_SMOOTH_ALPHA = 0.22;
const METERS_PER_DEG_LAT = 111320;

const els =
  typeof document !== 'undefined'
    ? {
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
        metricSensor: document.getElementById('metric-sensor'),
        btnSensorEnable: document.getElementById('btn-sensor-enable'),
        btnStop: document.getElementById('btn-stop'),
        settingsDialog: document.getElementById('settings-dialog'),
        btnSettingsClose: document.getElementById('btn-settings-close'),
        apiKeyInput: document.getElementById('api-key-input'),
        btnSaveKey: document.getElementById('btn-save-key'),
        btnClearKey: document.getElementById('btn-clear-key'),
      }
    : {};

const state = {
  mapsLoaded: false,
  mapsPromise: null,
  watchId: null,
  userPos: null,
  targetPlace: null, // { name, location: { lat, lng } }
  routePath: [], // [{ lat, lng }, ...]
  routeDurationMs: 0,
  routeTotalMeters: 0,
  lastRouteOrigin: null,
  lastRouteSegIdx: 0,
  offRouteStreak: 0,
  targetBearing: null,
  remainingMeters: null,
  deviceHeading: null,
  deviceHeadingUpdatedAt: 0,
  hasAbsoluteEvent: false,
  gpsHeading: null,
  lastMoveAnchor: null,
  lastAcceptedPosAt: 0,
  needleContinuousDeg: 0,
  lastRerouteAt: 0,
  isRerouting: false,
  sensorActive: false,
};

// --- Segédfüggvények (geodézia és 3D iránytű) ---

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

function toLocalMeters(ref, pt) {
  const cosLat = Math.cos(toRad(ref.lat));
  return {
    x: (pt.lng - ref.lng) * METERS_PER_DEG_LAT * cosLat,
    y: (pt.lat - ref.lat) * METERS_PER_DEG_LAT,
  };
}

function smoothHeading(prevDeg, nextDeg, alpha = HEADING_SMOOTH_ALPHA) {
  const normalizedNext = ((nextDeg % 360) + 360) % 360;
  if (typeof prevDeg !== 'number' || Number.isNaN(prevDeg)) {
    return normalizedNext;
  }
  const x =
    (1 - alpha) * Math.cos(toRad(prevDeg)) +
    alpha * Math.cos(toRad(normalizedNext));
  const y =
    (1 - alpha) * Math.sin(toRad(prevDeg)) +
    alpha * Math.sin(toRad(normalizedNext));
  if (Math.hypot(x, y) < 1e-9) {
    return normalizedNext;
  }
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

function computeAbsoluteCompassHeading(
  alphaDeg,
  betaDeg,
  gammaDeg,
  screenAngle = 0
) {
  if (typeof alphaDeg !== 'number' || Number.isNaN(alphaDeg)) return null;
  const bDeg =
    typeof betaDeg === 'number' && !Number.isNaN(betaDeg) ? betaDeg : 0;
  const gDeg =
    typeof gammaDeg === 'number' && !Number.isNaN(gammaDeg) ? gammaDeg : 0;

  const a = toRad(alphaDeg);
  const b = toRad(bDeg);
  const g = toRad(gDeg);
  const s = toRad(screenAngle || 0);

  const cA = Math.cos(a);
  const sA = Math.sin(a);
  const cB = Math.cos(b);
  const sB = Math.sin(b);
  const cG = Math.cos(g);
  const sG = Math.sin(g);

  // R mátrix 0. (telefon +X) és 1. (telefon +Y) oszlopának vízszintes ENU komponensei
  const xE = cA * cG - sA * sB * sG;
  const xN = sA * cG + cA * sB * sG;
  const yE = -sA * cB;
  const yN = cA * cB;

  // Képernyő jobb széle vektor az eszköz koordinátarendszerében: (cos(s), -sin(s), 0)
  const cS = Math.cos(s);
  const sS = Math.sin(s);
  const rx = cS * xE - sS * yE;
  const ry = cS * xN - sS * yN;

  // Ha a telefon teljesen élére van állítva, ne ugorjon a nyíl
  if (Math.hypot(rx, ry) < 0.15) return null;

  // Előre = Earth_Up × Screen_Right = (-ry, rx) -> irányszög = atan2(East, North)
  return (toDeg(Math.atan2(-ry, rx)) + 360) % 360;
}

function getScreenAngle() {
  if (typeof window === 'undefined') return 0;
  return window.screen?.orientation?.angle ?? window.orientation ?? 0;
}

function formatDistanceAndTime(meters) {
  const rounded = Math.max(0, Math.round(meters));
  if (rounded <= ARRIVAL_METERS) {
    return 'Megérkeztél · 0 m';
  }
  const distText =
    rounded >= 1000
      ? `${(rounded / 1000).toFixed(1).replace('.', ',')} km`
      : `${rounded} m`;

  let minutes;
  if (state.routeTotalMeters > 0 && state.routeDurationMs > 0) {
    const estMs = (meters / state.routeTotalMeters) * state.routeDurationMs;
    minutes = Math.max(1, Math.round(estMs / 60000));
  } else {
    minutes = Math.max(1, Math.round(meters / 75));
  }
  return `${distText} · ${minutes} perc`;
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
    )}&loading=async&libraries=places,routes,core&language=hu&callback=__gmapsReady`;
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
          speed: pos.coords.speed,
          accuracy: pos.coords.accuracy,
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
    polylineQuality: 'HIGH_QUALITY',
    fields: ['path', 'distanceMeters', 'durationMillis'],
  });

  if (!routes || !routes.length || !routes[0].path?.length) {
    throw new Error('Nem található gyalogos útvonal.');
  }

  const route = routes[0];
  const path = route.path.map((pt) => ({
    lat: typeof pt.lat === 'function' ? pt.lat() : pt.lat,
    lng: typeof pt.lng === 'function' ? pt.lng() : pt.lng,
  }));

  const startGap = haversineMeters(origin, path[0]);
  if (startGap > 5 && startGap <= 120) {
    path.unshift({ lat: origin.lat, lng: origin.lng });
  }

  state.routePath = path;
  state.routeTotalMeters = route.distanceMeters || 0;
  state.routeDurationMs = route.durationMillis || 0;
  state.lastRouteOrigin = { lat: origin.lat, lng: origin.lng };
  state.lastRouteSegIdx = 0;
  state.offRouteStreak = 0;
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
    state.lastAcceptedPosAt = Date.now();
    if (pos.accuracy == null || pos.accuracy <= 25) {
      state.lastMoveAnchor = { lat: pos.lat, lng: pos.lng };
    }

    setStatus('Legközelebbi nyitva lévő hely keresése...');
    const { Place } = await google.maps.importLibrary('places');

    const { places } = await Place.searchByText({
      textQuery: trimmed,
      fields: ['displayName', 'location', 'businessStatus'],
      locationBias: { center: { lat: pos.lat, lng: pos.lng }, radius: 5000 },
      isOpenNow: true,
      rankPreference: 'DISTANCE',
      maxResultCount: 10,
    });

    const candidates = (places || [])
      .filter((p) => p.location && p.businessStatus !== 'CLOSED_PERMANENTLY')
      .map((p) => {
        const loc = {
          lat: typeof p.location.lat === 'function' ? p.location.lat() : p.location.lat,
          lng: typeof p.location.lng === 'function' ? p.location.lng() : p.location.lng,
        };
        return {
          name: p.displayName || trimmed,
          location: loc,
          dist: haversineMeters(pos, loc),
        };
      })
      .sort((a, b) => a.dist - b.dist);

    if (!candidates.length) {
      setStatus('Nincs nyitva lévő találat a közelben.', true);
      return;
    }

    const chosen = candidates[0];
    state.targetPlace = {
      name: chosen.name,
      location: chosen.location,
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
  onPositionUpdate();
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
  state.lastRouteOrigin = null;
  state.lastRouteSegIdx = 0;
  state.offRouteStreak = 0;
  state.targetBearing = null;
  state.remainingMeters = null;
  state.gpsHeading = null;
  state.lastMoveAnchor = null;
  els.metricRecalc.hidden = true;
  els.metricSensor.hidden = true;
  showSearchView();
}

// --- Útvonalkövetés (szakaszra vetítés) és iránytű megjelenítés ---

function analyzePositionOnRoute(pos, path, prevSegIdx = 0) {
  if (!path || !path.length) {
    return {
      crossTrackDist: 0,
      remainingMeters: 0,
      remainingAlongRoute: 0,
      aimPoint: pos,
      segIdx: 0,
      projectedPoint: pos,
    };
  }

  if (path.length === 1) {
    const d = haversineMeters(pos, path[0]);
    return {
      crossTrackDist: d,
      remainingMeters: d,
      remainingAlongRoute: 0,
      aimPoint: path[0],
      segIdx: 0,
      projectedPoint: path[0],
    };
  }

  const segLens = new Array(path.length - 1);
  const projections = new Array(path.length - 1);
  let globalMinDist = Infinity;

  for (let i = 0; i < path.length - 1; i++) {
    segLens[i] = haversineMeters(path[i], path[i + 1]);
    const a = toLocalMeters(pos, path[i]);
    const b = toLocalMeters(pos, path[i + 1]);
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const lenSq = abx * abx + aby * aby;
    const t =
      lenSq > 1e-6
        ? Math.max(0, Math.min(1, -(a.x * abx + a.y * aby) / lenSq))
        : 0;
    const qx = a.x + t * abx;
    const qy = a.y + t * aby;
    const dist = Math.hypot(qx, qy);
    projections[i] = { i, t, dist };
    if (dist < globalMinDist) {
      globalMinDist = dist;
    }
  }

  // Két hasonlóan közeli szakasz (2 m-en belül) közül az előző szakaszhoz közelebbi győz
  let best = projections[0];
  let bestIdxDelta = Infinity;
  for (const p of projections) {
    if (p.dist <= globalMinDist + 2) {
      const delta = Math.abs(p.i - prevSegIdx);
      if (
        delta < bestIdxDelta ||
        (delta === bestIdxDelta && p.dist < best.dist)
      ) {
        best = p;
        bestIdxDelta = delta;
      }
    }
  }

  const bestIdx = best.i;
  const bestT = best.t;
  const bestDist = best.dist;

  const A = path[bestIdx];
  const B = path[bestIdx + 1];
  const Q = {
    lat: A.lat + bestT * (B.lat - A.lat),
    lng: A.lng + bestT * (B.lng - A.lng),
  };

  let remainingAlongRoute = haversineMeters(Q, B);
  for (let i = bestIdx + 1; i < path.length - 1; i++) {
    remainingAlongRoute += segLens[i];
  }

  const remainingMeters = remainingAlongRoute + Math.max(0, bestDist - 5);

  let need = LOOKAHEAD_METERS;
  let cur = Q;
  let aimPoint = path[path.length - 1];
  for (let i = bestIdx; i < path.length - 1; i++) {
    const next = path[i + 1];
    const d = haversineMeters(cur, next);
    if (d >= need && d > 0.1) {
      const frac = need / d;
      aimPoint = {
        lat: cur.lat + frac * (next.lat - cur.lat),
        lng: cur.lng + frac * (next.lng - cur.lng),
      };
      break;
    }
    need -= d;
    cur = next;
  }

  return {
    crossTrackDist: bestDist,
    remainingMeters,
    remainingAlongRoute,
    aimPoint,
    segIdx: bestIdx,
    projectedPoint: Q,
  };
}

async function maybeReroute(pos, crossTrackDist) {
  if (!state.targetPlace || state.isRerouting) {
    return;
  }

  if (
    typeof pos.accuracy === 'number' &&
    pos.accuracy > MAX_REROUTE_GPS_ACCURACY
  ) {
    return;
  }

  if (
    state.lastRouteOrigin &&
    haversineMeters(pos, state.lastRouteOrigin) <
      REROUTE_MIN_MOVE_FROM_ORIGIN_METERS
  ) {
    return;
  }

  if (crossTrackDist <= REROUTE_THRESHOLD_METERS) {
    state.offRouteStreak = 0;
    return;
  }

  state.offRouteStreak += 1;

  const immediateTrigger =
    crossTrackDist >= 30 && (pos.accuracy == null || pos.accuracy <= 20);
  if (state.offRouteStreak < REROUTE_CONFIRM_COUNT && !immediateTrigger) {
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
    state.offRouteStreak = 0;
    els.metricRecalc.hidden = true;
    onPositionUpdate();
  }
}

function renderNeedle() {
  if (state.targetBearing === null) return;

  const hasFreshCompass =
    state.deviceHeading !== null &&
    Date.now() - state.deviceHeadingUpdatedAt < 5000;

  let heading;
  if (hasFreshCompass) {
    heading = state.deviceHeading;
    els.metricSensor.hidden = true;
  } else if (state.gpsHeading !== null) {
    heading = state.gpsHeading;
    els.metricSensor.textContent = 'Haladási irány alapján';
    els.metricSensor.hidden = false;
  } else {
    heading = 0;
    els.metricSensor.textContent = 'Tájoló várakozik · indulj el vagy engedélyezd';
    els.metricSensor.hidden = false;
  }

  const desiredDeg = (state.targetBearing - heading + 360) % 360;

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

function onPositionUpdate() {
  if (!state.userPos || !state.targetPlace || !state.routePath.length) return;

  const analysis = analyzePositionOnRoute(
    state.userPos,
    state.routePath,
    state.lastRouteSegIdx
  );

  state.lastRouteSegIdx = analysis.segIdx;
  state.remainingMeters = analysis.remainingMeters;

  const targetPoint =
    analysis.remainingMeters <= ARRIVAL_METERS
      ? state.targetPlace.location
      : analysis.aimPoint;
  state.targetBearing = bearingDeg(state.userPos, targetPoint);

  els.metricDistance.textContent = formatDistanceAndTime(
    analysis.remainingMeters
  );

  void maybeReroute(state.userPos, analysis.crossTrackDist);
  renderNeedle();
}

// --- GPS és Iránytű szenzorok ---

function startTracking() {
  if (state.watchId !== null) {
    navigator.geolocation.clearWatch(state.watchId);
  }

  state.watchId = navigator.geolocation.watchPosition(
    (pos) => {
      const acc = pos.coords.accuracy;
      const now = Date.now();
      if (
        typeof acc === 'number' &&
        acc > MAX_ACCEPTABLE_GPS_ACCURACY &&
        state.userPos &&
        now - state.lastAcceptedPosAt < 15000
      ) {
        return;
      }

      const newPos = {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        heading: pos.coords.heading,
        speed: pos.coords.speed,
        accuracy: acc,
      };
      state.userPos = newPos;
      state.lastAcceptedPosAt = now;

      if (
        typeof pos.coords.heading === 'number' &&
        !Number.isNaN(pos.coords.heading) &&
        (pos.coords.speed == null || pos.coords.speed >= 0.5)
      ) {
        state.gpsHeading = smoothHeading(
          state.gpsHeading,
          pos.coords.heading,
          0.35
        );
      } else if (acc == null || acc <= 25) {
        if (state.lastMoveAnchor === null) {
          state.lastMoveAnchor = { lat: newPos.lat, lng: newPos.lng };
        } else if (haversineMeters(state.lastMoveAnchor, newPos) >= 5) {
          const moveBearing = bearingDeg(state.lastMoveAnchor, newPos);
          state.gpsHeading = smoothHeading(
            state.gpsHeading,
            moveBearing,
            0.35
          );
          state.lastMoveAnchor = { lat: newPos.lat, lng: newPos.lng };
        }
      }

      onPositionUpdate();
    },
    () => {},
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 10000 }
  );

  initOrientationSensor();
}

function handleAbsoluteOrientation(event) {
  if (typeof event.alpha !== 'number') return;
  state.hasAbsoluteEvent = true;
  const heading = computeAbsoluteCompassHeading(
    event.alpha,
    event.beta,
    event.gamma,
    getScreenAngle()
  );
  if (heading === null) return;
  state.deviceHeading = smoothHeading(state.deviceHeading, heading);
  state.deviceHeadingUpdatedAt = Date.now();
  renderNeedle();
}

function handleOrientation(event) {
  if (typeof event.webkitCompassHeading === 'number') {
    if (
      typeof event.webkitCompassAccuracy === 'number' &&
      event.webkitCompassAccuracy < 0
    ) {
      return;
    }
    const heading =
      (event.webkitCompassHeading + getScreenAngle() + 360) % 360;
    state.deviceHeading = smoothHeading(state.deviceHeading, heading);
    state.deviceHeadingUpdatedAt = Date.now();
    renderNeedle();
    return;
  }

  if (
    event.absolute === true &&
    !state.hasAbsoluteEvent &&
    typeof event.alpha === 'number'
  ) {
    const heading = computeAbsoluteCompassHeading(
      event.alpha,
      event.beta,
      event.gamma,
      getScreenAngle()
    );
    if (heading === null) return;
    state.deviceHeading = smoothHeading(state.deviceHeading, heading);
    state.deviceHeadingUpdatedAt = Date.now();
    renderNeedle();
  }
}

function requestSensorOnGesture() {
  if (state.sensorActive) return;

  if (
    typeof DeviceOrientationEvent !== 'undefined' &&
    typeof DeviceOrientationEvent.requestPermission === 'function'
  ) {
    DeviceOrientationEvent.requestPermission()
      .then((res) => {
        if (res === 'granted') {
          window.addEventListener('deviceorientation', handleOrientation, true);
          state.sensorActive = true;
          els.btnSensorEnable.hidden = true;
          renderNeedle();
        } else {
          els.btnSensorEnable.hidden = false;
        }
      })
      .catch(() => {
        els.btnSensorEnable.hidden = false;
      });
    return;
  }

  initOrientationSensor();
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

  window.addEventListener(
    'deviceorientationabsolute',
    handleAbsoluteOrientation,
    true
  );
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
      renderNeedle();
    }
  } catch {
    // Felhasználó elutasította
  }
}

// --- Eseménykezelők ---

if (typeof document !== 'undefined') {
  els.searchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    requestSensorOnGesture();
    void findNearestOpenPlace(els.searchInput.value);
  });

  document.querySelectorAll('.chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      requestSensorOnGesture();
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
    if (!window.location.hash || !window.location.hash.startsWith('#key=')) {
      return;
    }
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
    history.replaceState(
      null,
      '',
      window.location.pathname + window.location.search
    );
  }

  initKeyFromHash();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    haversineMeters,
    bearingDeg,
    toLocalMeters,
    smoothHeading,
    computeAbsoluteCompassHeading,
    analyzePositionOnRoute,
  };
}

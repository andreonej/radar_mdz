import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { defaultRadarConfig } from '../config/radarConfig';
import { calculateDistanceKm, DEFAULT_RADAR_BOUNDS, type GeoPoint } from '../services/geography';
import { ImageProcessorClient } from '../services/processor/ImageProcessorClient';
import { DEFAULT_PROCESSOR_CONFIG, type ProcessedRadarFrame } from '../services/processor/ImageProcessor';
import { clearStoredLocation, loadRememberPreference, loadStoredLocation, saveRememberPreference, saveStoredLocation } from '../services/location';
import { AlertEngine, assessPrecipitationFootprint, precipitationPixelRectangles, precipitationRectangleGeoRing, DEFAULT_ALERT_CONFIG, MIN_APPROACH_SPEED_KMH, SoundAlertPlayer, isHailActionable, type CellAlert } from '../services/alerts';
import { trackCellSequence } from '../services/tracking/CellTracker';
import { RadarIngestion } from '../services/radar/RadarIngestion';
import { RadarStorage } from '../services/radar/RadarStorage';
import type { RadarFrameMetadata, RadarIngestionSnapshot, RadarOperationalStatus } from '../types/radar';
import { formatMendozaClock, formatAgeLabelEs, getAgeMinutes } from '../utils/time';

const STATUS_LABEL: Record<RadarOperationalStatus, string> = { ONLINE: 'En vivo', DELAYED: 'Con demora', OFFLINE: 'Sin datos', ERROR: 'Error de conexión' };
const STATUS_CLASS: Record<RadarOperationalStatus, string> = { ONLINE: 'status-online', DELAYED: 'status-delayed', OFFLINE: 'status-offline', ERROR: 'status-error' };
const radarOrigin: GeoPoint = { lat: -34, lon: -68 };
const ENABLE_WEATHER_WIDGETS = false;
/** Las celdas más lejanas que esto no ocupan el panel ni el mapa (se pueden mostrar a demanda). */
const INTEREST_RADIUS_KM = 100;

interface UserLocation { point: GeoPoint; accuracyMeters: number; source: 'gps' | 'manual'; }
interface LocationReflectivity { frameId: string; status: 'loading' | 'sampled' | 'error'; dbz: number | null; }
type PointImpactStatus = 'NONE' | 'PRECIPITATION' | 'STRONG_ECHO' | 'INTENSE_CORE';
interface PointImpactState { status: PointImpactStatus; clearFrames: number; lastFrameId: string | null; targetKey: string | null; lastDbz: number | null; }

function classifyPointImpact(dbz: number | null): PointImpactStatus {
  if (dbz === null) return 'NONE';
  if (dbz >= DEFAULT_ALERT_CONFIG.highDbz) return 'INTENSE_CORE';
  if (dbz >= DEFAULT_ALERT_CONFIG.minDbz) return 'STRONG_ECHO';
  if (dbz >= DEFAULT_PROCESSOR_CONFIG.precipitationMinDbz) return 'PRECIPITATION';
  return 'NONE';
}

function RadarMap({ imageUrl, cells, precipitationCells, imageDimensions, selectedCellId, onSelect, userLocation, pickLocation, onMapPick, projection, projectionStart, centerVersion }: { imageUrl: string | null; cells: ReturnType<typeof trackCellSequence>[number]['activeCells']; precipitationCells: ReturnType<typeof trackCellSequence>[number]['activeCells']; imageDimensions: { width: number; height: number }; selectedCellId: string | null; onSelect: (id: string) => void; userLocation: UserLocation | null; pickLocation: boolean; onMapPick: (point: GeoPoint) => void; projection: CellAlert['projection'] | null; projectionStart: GeoPoint | null; centerVersion: number }) {
  const mapRef = useRef<L.Map | null>(null);
  const overlayRef = useRef<L.ImageOverlay | null>(null);
  const cellsLayerRef = useRef<L.LayerGroup | null>(null);
  const locationLayerRef = useRef<L.LayerGroup | null>(null);
  const projectionLayerRef = useRef<L.LayerGroup | null>(null);
  const precipitationLayerRef = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    const node = document.getElementById('radar-map');
    if (!node) return;
    const map = L.map(node, { zoomControl: false, preferCanvas: true }).setView([-33.2, -68], 6);
    node.dataset.mapZoom = String(map.getZoom());
    map.on('zoomend', () => { node.dataset.mapZoom = String(map.getZoom()); });
    L.control.zoom({ position: 'bottomright' }).addTo(map);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors', maxZoom: 19, maxNativeZoom: 19 }).addTo(map);
    precipitationLayerRef.current = L.layerGroup().addTo(map);
    cellsLayerRef.current = L.layerGroup().addTo(map);
    locationLayerRef.current = L.layerGroup().addTo(map);
    projectionLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    return () => { map.remove(); mapRef.current = null; overlayRef.current = null; cellsLayerRef.current = null; locationLayerRef.current = null; projectionLayerRef.current = null; precipitationLayerRef.current = null; };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (imageUrl && overlayRef.current) overlayRef.current.setUrl(imageUrl);
    else if (imageUrl) overlayRef.current = L.imageOverlay(imageUrl, [[DEFAULT_RADAR_BOUNDS.south, DEFAULT_RADAR_BOUNDS.west], [DEFAULT_RADAR_BOUNDS.north, DEFAULT_RADAR_BOUNDS.east]], { opacity: 0.78, interactive: false }).addTo(map);
    else { overlayRef.current?.remove(); overlayRef.current = null; }
  }, [imageUrl]);

  useEffect(() => {
    const layer = cellsLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    for (const cell of cells) {
      const selected = cell.cellId === selectedCellId;
      L.circleMarker([cell.positionGeo.lat, cell.positionGeo.lon], { radius: selected ? 10 : 6, color: selected ? '#fbbf24' : '#7dd3fc', fillColor: selected ? '#f59e0b' : '#0ea5e9', fillOpacity: selected ? 1 : 0.62, weight: selected ? 3 : 2 })
        .bindTooltip(`${cell.currentCore.maxDbz} dBZ`, { direction: 'top' }).on('click', () => onSelect(cell.cellId)).addTo(layer);
    }
    L.circleMarker([radarOrigin.lat, radarOrigin.lon], { radius: 4, color: '#fff', fillColor: '#fff', fillOpacity: 1, weight: 1 }).bindTooltip('Radar DCC').addTo(layer);
  }, [cells, selectedCellId, onSelect]);

  useEffect(() => {
    const layer = precipitationLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    for (const cell of precipitationCells) {
      const rectangles = precipitationPixelRectangles(cell.currentCore.pixelIndices, imageDimensions.width);
      for (const rectangle of rectangles) {
        L.polygon(precipitationRectangleGeoRing(rectangle, imageDimensions).map(({ lat, lon }) => [lat, lon] as L.LatLngTuple), {
          stroke: false, fillColor: '#38bdf8', fillOpacity: 0.12, interactive: false,
        }).addTo(layer);
      }
    }
  }, [precipitationCells, imageDimensions]);

  useEffect(() => {
    const layer = locationLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    if (!userLocation) return;
    const { point, accuracyMeters, source } = userLocation;
    mapRef.current?.panTo([point.lat, point.lon], { animate: true });
    for (const radiusKm of [10, 25, 50]) L.circle([point.lat, point.lon], { radius: radiusKm * 1000, color: '#c4b5fd', fillColor: '#a78bfa', fillOpacity: 0.015, opacity: 0.34, weight: 1, dashArray: '3 8', interactive: false }).bindTooltip(`${radiusKm} km`, { permanent: true, direction: 'center', className: 'range-label' }).addTo(layer);
    if (accuracyMeters > 0) L.circle([point.lat, point.lon], { radius: accuracyMeters, color: '#f472b6', fillColor: '#f472b6', fillOpacity: 0.08, weight: 1, dashArray: '4 5' }).addTo(layer);
    L.circleMarker([point.lat, point.lon], { radius: 8, color: '#fff', fillColor: '#ec4899', fillOpacity: 1, weight: 2 })
      .bindTooltip(source === 'gps' ? 'Tu ubicación' : 'Punto elegido', { direction: 'top' }).addTo(layer);
  }, [userLocation]);

  useEffect(() => {
    const layer = projectionLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    if (!projection) return;
    const points = [...(projectionStart ? [L.latLng(projectionStart.lat, projectionStart.lon)] : []), ...projection.positions.map((position) => L.latLng(position.center.lat, position.center.lon))];
    L.polyline(points, { color: '#c4b5fd', weight: 2, opacity: 0.78, dashArray: '7 8', interactive: false }).addTo(layer);
    for (const position of projection.positions) L.circleMarker([position.center.lat, position.center.lon], { radius: 7, color: '#f5f3ff', weight: 2, fillColor: '#8b7cf6', fillOpacity: 1 }).bindTooltip(`+${position.minutes} min`, { permanent: true, direction: 'top', className: 'projection-label' }).addTo(layer);
    if (userLocation && points.length) L.polyline([points.at(-1)!, [userLocation.point.lat, userLocation.point.lon]], { color: '#fbbf24', weight: 1, opacity: 0.4, dashArray: '3 7', interactive: false }).addTo(layer);
  }, [projection, projectionStart, userLocation]);

  useEffect(() => {
    if (userLocation) mapRef.current?.panTo([userLocation.point.lat, userLocation.point.lon], { animate: true });
  }, [centerVersion, userLocation]);

  useEffect(() => {
    const map = mapRef.current;
    const node = map?.getContainer();
    if (!map || !node) return;
    const handleClick = (event: L.LeafletMouseEvent) => onMapPick({ lat: event.latlng.lat, lon: event.latlng.lng });
    node.classList.toggle('picking-location', pickLocation);
    if (pickLocation) map.on('click', handleClick); else map.off('click', handleClick);
    return () => { map.off('click', handleClick); node.classList.remove('picking-location'); };
  }, [pickLocation, onMapPick]);

  return <div id="radar-map" className="radar-map" aria-label="Mapa de reflectividad del radar de Mendoza" />;
}

export function App() {
  const storage = useMemo(() => new RadarStorage(defaultRadarConfig.dbName, defaultRadarConfig.dbVersion), []);
  const ingestion = useMemo(() => new RadarIngestion({ config: defaultRadarConfig, storage }), [storage]);
  const processor = useMemo(() => new ImageProcessorClient(), []);
  const alertEngine = useMemo(() => new AlertEngine(), []);
  const soundPlayer = useMemo(() => new SoundAlertPlayer(), []);
  const [snapshot, setSnapshot] = useState<RadarIngestionSnapshot>(() => ingestion.getSnapshot());
  const [frames, setFrames] = useState<RadarFrameMetadata[]>([]);
  const [processed, setProcessed] = useState<ProcessedRadarFrame[]>([]);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const activeFrameIdRef = useRef<string | null>(null);
  const isLiveRef = useRef(true);
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const [isLive, setIsLive] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [selectedCellId, setSelectedCellId] = useState<string | null>(null);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [userLocation, setUserLocation] = useState<UserLocation | null>(null);
  const [locationReflectivity, setLocationReflectivity] = useState<LocationReflectivity | null>(null);
  const [pointImpact, setPointImpact] = useState<PointImpactState>({ status: 'NONE', clearFrames: 0, lastFrameId: null, targetKey: null, lastDbz: null });
  const [locationMessage, setLocationMessage] = useState('La ubicación solo se consulta cuando pulsas el botón.');
  const [isLocating, setIsLocating] = useState(false);
  const [pickLocation, setPickLocation] = useState(false);
  const [sheetLevel, setSheetLevel] = useState<-1 | 0 | 1 | 2>(-1);
  const [showAllCells, setShowAllCells] = useState(false);
  const [showFarCells, setShowFarCells] = useState(false);
  const [rememberLocation, setRememberLocation] = useState(() => loadRememberPreference());
  const [centerVersion, setCenterVersion] = useState(0);
  const sheetStartY = useRef<number | null>(null);
  const sheetDragged = useRef(false);
  const precipitationSoundCooldowns = useRef(new Map<string, number>());

  useEffect(() => {
    const unsub = ingestion.subscribe((next) => {
      setSnapshot(next);
      void storage.getValidFramesMetadata().then((records) => {
        const recent = records.slice(-18);
        setFrames((previous) => previous.length === recent.length && previous.every((frame, index) => frame.id === recent[index]?.id) ? previous : recent);
      });
    });
    ingestion.start();
    return () => { unsub(); ingestion.stop(); processor.dispose(); void soundPlayer.dispose(); };
  }, [ingestion, storage, processor, soundPlayer]);

  useEffect(() => {
    if (frames.length === 0) { setProcessed([]); return; }
    let cancelled = false;
    void (async () => {
      const subset = frames.slice(-18);
      const results: ProcessedRadarFrame[] = [];
      for (const meta of subset) {
        const record = await storage.getFrameById(meta.id);
        if (!record) continue;
        try { results.push(await processor.processAndCacheFrame(record, storage, DEFAULT_RADAR_BOUNDS)); } catch (error) { console.error('No se pudo procesar el frame', meta.id, error); }
      }
      if (!cancelled) {
        setProcessed(results);
        const selectedFrameId = activeFrameIdRef.current;
        const preservedIndex = selectedFrameId ? results.findIndex((frame) => frame.frameId === selectedFrameId) : -1;
        if (isLiveRef.current || preservedIndex < 0) setSelectedIndex(results.length - 1);
        else setSelectedIndex(preservedIndex);
      }
    })();
    return () => { cancelled = true; };
  }, [frames, storage, processor]);

  useEffect(() => {
    const listener = (event: Event) => { event.preventDefault(); setInstallPrompt(event as BeforeInstallPromptEvent); };
    window.addEventListener('beforeinstallprompt', listener);
    return () => window.removeEventListener('beforeinstallprompt', listener);
  }, []);

  const activeFrame = processed[selectedIndex] ?? null;
  const activeFrameDimensions = useMemo(() => ({ width: activeFrame?.width ?? 500, height: activeFrame?.height ?? 700 }), [activeFrame?.width, activeFrame?.height]);
  activeFrameIdRef.current = activeFrame?.frameId ?? null;
  isLiveRef.current = isLive;
  const trackingHistory = useMemo(() => processed.length ? trackCellSequence(processed) : [], [processed]);
  const precipitationTrackingHistory = useMemo(() => processed.length
    ? trackCellSequence(processed.map((frame) => ({ ...frame, cells: frame.precipitationAreas ?? [] })))
    : [], [processed]);
  const tracks = trackingHistory[selectedIndex]?.activeCells ?? [];
  const precipitationTracks = precipitationTrackingHistory[selectedIndex]?.activeCells ?? [];
  const selectedCell = tracks.find((cell) => cell.cellId === selectedCellId) ?? tracks[0] ?? null;
  const selectCell = useCallback((id: string) => setSelectedCellId(id), []);
  const alerts = useMemo(() => alertEngine.evaluate(tracks, { radarFresh: snapshot.isDataFreshForAlerts, referencePoint: userLocation?.point ?? null, referenceAccuracyKm: userLocation ? userLocation.accuracyMeters / 1000 : 0 }), [alertEngine, tracks, snapshot.isDataFreshForAlerts, userLocation]);
  const selectedCellAlert = alerts.find((alert) => alert.cellId === selectedCell?.cellId) ?? null;
  const proximityOrder: Record<CellAlert['proximity'], number> = { OVER_AREA: 0, APPROACHING: 1, NEARBY: 2, RECEDING: 3, OUTSIDE: 4, UNKNOWN: 5 };
  const focusedAlert = userLocation
    ? [...alerts].sort((a, b) => proximityOrder[a.proximity] - proximityOrder[b.proximity] || alertEngine.getRiskRank(b.risk) - alertEngine.getRiskRank(a.risk) || (a.distanceToTargetKm ?? Infinity) - (b.distanceToTargetKm ?? Infinity))[0] ?? selectedCellAlert
    : selectedCellAlert;
  const focusedCell = tracks.find((cell) => cell.cellId === focusedAlert?.cellId) ?? selectedCell;
  const relevantCells = [...tracks].sort((a, b) => {
    if (!userLocation) return b.currentCore.maxDbz - a.currentCore.maxDbz || b.currentCore.areaKm2 - a.currentCore.areaKm2;
    const alertA = alerts.find((alert) => alert.cellId === a.cellId);
    const alertB = alerts.find((alert) => alert.cellId === b.cellId);
    return (proximityOrder[alertA?.proximity ?? 'UNKNOWN'] - proximityOrder[alertB?.proximity ?? 'UNKNOWN'])
      || ((alertA?.movement === 'APPROACHING' ? 0 : 1) - (alertB?.movement === 'APPROACHING' ? 0 : 1))
      || ((alertA?.distanceToTargetKm ?? Infinity) - (alertB?.distanceToTargetKm ?? Infinity))
      || (b.currentCore.maxDbz - a.currentCore.maxDbz);
  });
  const distanceByCell = new Map(alerts.map((alert) => [alert.cellId, alert.distanceToTargetKm]));
  const isInInterestZone = (cell: (typeof tracks)[number]) => {
    if (!userLocation) return true;
    const distanceKm = distanceByCell.get(cell.cellId);
    return distanceKm !== undefined && distanceKm !== null && distanceKm <= INTEREST_RADIUS_KM;
  };
  const zoneCells = relevantCells.filter(isInInterestZone);
  const farCellCount = userLocation ? relevantCells.length - zoneCells.length : 0;
  const listCells = showFarCells ? relevantCells : zoneCells;
  const mapCells = showFarCells || !userLocation ? tracks : tracks.filter((cell) => isInInterestZone(cell) || cell.cellId === focusedCell?.cellId);
  const hailCandidate = userLocation ? alerts
    .filter((alert) => isHailActionable(alert, 'POTENTIAL'))
    .sort((a, b) => (a.distanceToTargetKm ?? Infinity) - (b.distanceToTargetKm ?? Infinity))[0] ?? null : null;
  const hailInsufficient = userLocation ? alerts
    .filter((alert) => isHailActionable(alert, 'INSUFFICIENT'))
    .sort((a, b) => (a.distanceToTargetKm ?? Infinity) - (b.distanceToTargetKm ?? Infinity))[0] ?? null : null;
  const hailCell = tracks.find((cell) => cell.cellId === hailCandidate?.cellId) ?? null;
  const hailInsufficientCell = tracks.find((cell) => cell.cellId === hailInsufficient?.cellId) ?? null;
  const sampledDbz = locationReflectivity !== null && locationReflectivity.frameId === activeFrame?.frameId && locationReflectivity.status === 'sampled' ? locationReflectivity.dbz : null;
  const precipitationAssessment = useMemo(() => assessPrecipitationFootprint(
    precipitationTracks,
    activeFrameDimensions,
    userLocation?.point ?? null,
    snapshot.isDataFreshForAlerts,
  ), [precipitationTracks, activeFrameDimensions, userLocation, snapshot.isDataFreshForAlerts]);
  const hailFootprintWatch = (() => {
    const footprint = precipitationAssessment.cell;
    const impactRelevant = precipitationAssessment.status === 'OVER_AREA' || precipitationAssessment.status === 'APPROACHING';
    if (!impactRelevant || !footprint || footprint.currentCore.maxDbz < DEFAULT_ALERT_CONFIG.hailPotentialDbz
      || footprint.history.length < 3 || footprint.trackingConfidence === 'LOW') return false;
    return footprint.history.slice(-3).filter((observation) => observation.maxDbz >= DEFAULT_ALERT_CONFIG.hailPotentialDbz).length >= 2;
  })();
  const precipitationMapCells = precipitationTracks.filter((cell) => cell.lifecycleState !== 'COASTED' && (!userLocation
    || calculateDistanceKm(cell.positionGeo, userLocation.point) - Math.min(25, Math.sqrt(Math.max(0, cell.currentCore.areaKm2) / Math.PI)) <= INTEREST_RADIUS_KM
    || cell.cellId === precipitationAssessment.cell?.cellId));
  const hasDirectPrecipitationEcho = sampledDbz !== null && sampledDbz >= 20 && (!isLive || snapshot.isDataFreshForAlerts);
  const targetKey = userLocation ? `${userLocation.point.lat.toFixed(5)},${userLocation.point.lon.toFixed(5)}` : null;
  const livePointImpactStatus = isLive && snapshot.isDataFreshForAlerts && pointImpact.targetKey === targetKey ? pointImpact.status : 'NONE';
  const pointImpactStatus: PointImpactStatus = isLive ? livePointImpactStatus : classifyPointImpact(sampledDbz);
  const pointImpactRecentlyClearing = isLive && snapshot.isDataFreshForAlerts
    && pointImpact.targetKey === targetKey && pointImpact.status !== 'NONE' && pointImpact.clearFrames > 0;
  const directPointRisk = sampledDbz === null || sampledDbz < DEFAULT_ALERT_CONFIG.minDbz || !snapshot.isDataFreshForAlerts || !isLive
    ? 'NONE'
    : sampledDbz >= DEFAULT_ALERT_CONFIG.criticalDbz ? 'CRITICAL'
      : sampledDbz >= DEFAULT_ALERT_CONFIG.highDbz ? 'HIGH' : 'MODERATE';

  useEffect(() => {
    if (!userLocation || !activeFrame || isPlaying) { setLocationReflectivity(null); return; }
    let cancelled = false;
    const frameId = activeFrame.frameId;
    setLocationReflectivity({ frameId, status: 'loading', dbz: null });
    void storage.getFrameById(frameId).then(async (record) => {
      if (!record) throw new Error(`No se encontró el PNG ${frameId}.`);
      const sample = await processor.sampleReflectivityAtPoint(record, userLocation.point, DEFAULT_RADAR_BOUNDS);
      if (!cancelled) setLocationReflectivity({ frameId, status: 'sampled', dbz: sample?.dbz ?? null });
    }).catch((error: unknown) => {
      if (!cancelled) {
        console.warn('No se pudo leer la reflectividad exacta en la ubicación.', error);
        setLocationReflectivity({ frameId, status: 'error', dbz: null });
      }
    });
    return () => { cancelled = true; };
  }, [activeFrame?.frameId, userLocation, isPlaying, storage, processor]);

  useEffect(() => {
    if (!isLive) return;
    if (!userLocation || !snapshot.isDataFreshForAlerts) {
      setPointImpact((previous) => previous.status === 'NONE' && previous.lastDbz === null && previous.targetKey === null && previous.lastFrameId === null
        ? previous
        : { status: 'NONE', clearFrames: 0, lastFrameId: null, targetKey: null, lastDbz: null });
      return;
    }
    if (!activeFrame || !locationReflectivity || locationReflectivity.frameId !== activeFrame.frameId || locationReflectivity.status !== 'sampled') return;
    const frameId = activeFrame.frameId;
    const currentTargetKey = `${userLocation.point.lat.toFixed(5)},${userLocation.point.lon.toFixed(5)}`;
    const observedStatus = classifyPointImpact(locationReflectivity.dbz);
    setPointImpact((previous) => {
      const prior = previous.targetKey === currentTargetKey
        ? previous
        : { status: 'NONE' as const, clearFrames: 0, lastFrameId: null, targetKey: currentTargetKey, lastDbz: null };
      if (prior.lastFrameId === frameId) return prior;
      if (observedStatus !== 'NONE') {
        return { status: observedStatus, clearFrames: 0, lastFrameId: frameId, targetKey: currentTargetKey, lastDbz: locationReflectivity.dbz };
      }
      if (prior.status === 'NONE') {
        return { ...prior, clearFrames: 0, lastFrameId: frameId, targetKey: currentTargetKey };
      }
      const clearFrames = prior.clearFrames + 1;
      return clearFrames >= 2
        ? { status: 'NONE', clearFrames: 0, lastFrameId: frameId, targetKey: currentTargetKey, lastDbz: null }
        : { ...prior, clearFrames, lastFrameId: frameId, targetKey: currentTargetKey };
    });
  }, [userLocation, isLive, snapshot.isDataFreshForAlerts, activeFrame?.frameId, locationReflectivity]);

  useEffect(() => {
    if (!soundEnabled || !snapshot.isDataFreshForAlerts || !userLocation || !isLive) return;
    let anotherAlertPlayed = false;
    for (const alert of alerts) {
      if (alertEngine.shouldNotify(alert, 'APPROACH')) { void soundPlayer.play(); anotherAlertPlayed = true; }
      if (alertEngine.shouldNotify(alert, 'HAIL')) { void soundPlayer.play(); anotherAlertPlayed = true; }
    }
    if (!anotherAlertPlayed && (pointImpactStatus === 'INTENSE_CORE' || pointImpactStatus === 'STRONG_ECHO')) {
      const category = 'POINT_IMPACT';
      const lastPlayedAt = precipitationSoundCooldowns.current.get(category) ?? 0;
      const now = Date.now();
      if (now - lastPlayedAt >= DEFAULT_ALERT_CONFIG.cooldownMinutes * 60_000) {
        precipitationSoundCooldowns.current.set(category, now);
        void soundPlayer.play();
        anotherAlertPlayed = true;
      }
    }
    if (!anotherAlertPlayed && (precipitationAssessment.status === 'APPROACHING' || precipitationAssessment.status === 'OVER_AREA')) {
      const category = precipitationAssessment.status;
      const lastPlayedAt = precipitationSoundCooldowns.current.get(category) ?? 0;
      const now = Date.now();
      if (now - lastPlayedAt >= DEFAULT_ALERT_CONFIG.cooldownMinutes * 60_000) {
        precipitationSoundCooldowns.current.set(category, now);
        void soundPlayer.play();
      }
    }
  }, [alerts, alertEngine, pointImpactStatus, precipitationAssessment, soundEnabled, snapshot.isDataFreshForAlerts, soundPlayer, userLocation, isLive]);

  useEffect(() => {
    if (!isPlaying || processed.length < 2) return;
    if (selectedIndex >= processed.length - 1) { setIsPlaying(false); setIsLive(true); return; }
    const timer = window.setTimeout(() => setSelectedIndex((index) => Math.min(index + 1, processed.length - 1)), 1000 / playbackRate);
    return () => window.clearTimeout(timer);
  }, [isPlaying, selectedIndex, processed.length, playbackRate]);

  useEffect(() => {
    let objectUrl: string | null = null;
    const frameId = activeFrame?.frameId;
    if (!frameId) { setPreviewUrl(null); return; }
    void storage.getFrameById(frameId).then((record) => {
      if (record) { objectUrl = URL.createObjectURL(record.blob); setPreviewUrl(objectUrl); }
    });
    return () => { if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [activeFrame?.frameId, storage]);

  const latestLabel = snapshot.latestFrame ? formatMendozaClock(new Date(snapshot.latestFrame.timestampUtc), defaultRadarConfig.localTimezone) : 'Esperando el primer cuadro';
  const activeTime = activeFrame ? formatMendozaClock(new Date(activeFrame.timestampUtc), defaultRadarConfig.localTimezone) : latestLabel;
  const historyMinutes = processed.length > 1 ? Math.round((Date.parse(processed.at(-1)!.timestampUtc) - Date.parse(processed[0]!.timestampUtc)) / 60_000) : 0;

  useEffect(() => {
    if (!rememberLocation) return;
    const stored = loadStoredLocation();
    if (stored) {
      setUserLocation({ point: stored.point, accuracyMeters: stored.accuracyMeters, source: stored.source });
      setLocationMessage(stored.source === 'gps' ? 'Usando tu última ubicación guardada en este dispositivo.' : 'Usando el punto que elegiste la última vez.');
    }
    if (stored?.source === 'manual' || !navigator.geolocation || !navigator.permissions?.query) return;
    let cancelled = false;
    // Solo se refresca la posición sin preguntar si el permiso ya fue concedido; nunca se muestra un aviso de permiso por sorpresa.
    void navigator.permissions.query({ name: 'geolocation' }).then((status) => { if (!cancelled && status.state === 'granted') requestLocation(true); }).catch(() => undefined);
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function installApp() { if (!installPrompt) return; await installPrompt.prompt(); setInstallPrompt(null); }

  function persistLocation(location: UserLocation) {
    if (rememberLocation) saveStoredLocation(location);
  }

  function requestLocation(silent = false) {
    if (!navigator.geolocation) { if (!silent) setLocationMessage('Este navegador no ofrece geolocalización. Puedes marcar un punto en el mapa.'); return; }
    setIsLocating(true);
    setLocationMessage(silent ? 'Actualizando tu ubicación…' : 'Solicitando permiso de ubicación…');
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        const location: UserLocation = { point: { lat: coords.latitude, lon: coords.longitude }, accuracyMeters: coords.accuracy, source: 'gps' };
        setUserLocation(location);
        persistLocation(location);
        setLocationMessage(`Ubicación obtenida con precisión aproximada de ${Math.round(coords.accuracy)} m.`);
        setIsLocating(false);
        setPickLocation(false);
      },
      (error) => {
        const message = silent ? 'No se pudo actualizar la ubicación; se usa la última guardada.'
          : error.code === error.PERMISSION_DENIED ? 'Permiso denegado. Puedes elegir tu ubicación directamente en el mapa.' : 'No se pudo obtener la ubicación. Puedes elegir un punto en el mapa.';
        setLocationMessage(message);
        setIsLocating(false);
      },
      { enableHighAccuracy: true, maximumAge: 30_000, timeout: 15_000 }
    );
  }
  function locateMe() { requestLocation(false); }

  function toggleRememberLocation(remember: boolean) {
    setRememberLocation(remember);
    saveRememberPreference(remember);
    if (!remember) clearStoredLocation();
    else if (userLocation) saveStoredLocation(userLocation);
  }

  const handleMapPick = useCallback((point: GeoPoint) => {
    const location: UserLocation = { point, accuracyMeters: 0, source: 'manual' };
    setUserLocation(location);
    if (rememberLocation) saveStoredLocation(location);
    setLocationMessage('Punto elegido manualmente en el mapa.');
    setPickLocation(false);
  }, [rememberLocation]);

  function seekFrame(index: number) { setIsPlaying(false); setIsLive(index >= processed.length - 1); setSelectedIndex(index); }
  function goLive() { setIsPlaying(false); setIsLive(true); setSelectedIndex(processed.length - 1); }
  function togglePlayback() {
    if (!processed.length) return;
    setIsLive(false);
    if (selectedIndex >= processed.length - 1) setSelectedIndex(0);
    setIsPlaying((playing) => !playing);
  }

  const cellSituation = focusedAlert?.proximity === 'OVER_AREA'
    ? 'ALERTA: una celda ya alcanza tu zona.'
    : focusedAlert?.proximity === 'APPROACHING'
      ? `ALERTA: la celda ${focusedAlert.cellId} se aproxima${focusedAlert.etaMinutes !== null ? ` · posible llegada en ~${focusedAlert.etaMinutes} min` : ''}.`
      : focusedAlert?.proximity === 'RECEDING'
        ? 'Sin alerta de aproximación: la celda se está alejando de tu ubicación.'
        : focusedAlert?.proximity === 'NEARBY'
          ? 'La celda está cerca, sin proyección clara hacia tu zona.'
          : focusedAlert?.proximity === 'OUTSIDE'
            ? 'La proyección actual no alcanza tu zona en 45 minutos.'
          : userLocation && !snapshot.isDataFreshForAlerts
                ? 'Sin datos recientes para evaluar la situación en tu zona.'
          : 'Activa tu ubicación para saber si la tormenta afecta tu zona.';

  const pointObservation = !locationReflectivity || locationReflectivity.frameId !== activeFrame?.frameId || locationReflectivity.status === 'loading'
    ? isPlaying ? 'La lectura puntual se pausa durante la animación.' : 'Leyendo reflectividad exacta en tu ubicación…'
    : locationReflectivity.status === 'error'
      ? 'No se pudo leer la reflectividad exacta de este frame.'
      : sampledDbz !== null
        ? !isLive
          ? `Frame histórico: ${sampledDbz} dBZ en el píxel exacto de tu ubicación.`
          : !snapshot.isDataFreshForAlerts
            ? `La última imagen marcaba ${sampledDbz} dBZ en tu punto, pero los datos están vencidos y no generan alerta actual.`
            : sampledDbz >= DEFAULT_ALERT_CONFIG.minDbz
              ? `Eco de ${sampledDbz} dBZ detectado exactamente sobre tu ubicación.`
              : sampledDbz >= 20
                ? `Eco compatible con precipitación (${sampledDbz} dBZ) en tu punto; intensidad insuficiente para alerta de tormenta.`
              : `Eco débil de ${sampledDbz} dBZ en tu punto; debajo del umbral inicial de ${DEFAULT_ALERT_CONFIG.minDbz} dBZ. Los núcleos seguidos se identifican desde 45 dBZ.`
        : 'Sin eco detectable en el píxel exacto de tu ubicación.';

  const heroTone = !userLocation || !isLive ? 'neutral' : !snapshot.isDataFreshForAlerts ? 'neutral'
    : pointImpactStatus === 'INTENSE_CORE' || pointImpactStatus === 'STRONG_ECHO' ? 'danger'
      : pointImpactStatus === 'PRECIPITATION' || pointImpactRecentlyClearing ? 'warn'
        : focusedAlert?.proximity === 'APPROACHING' || focusedAlert?.proximity === 'OVER_AREA' ? 'danger' : focusedAlert?.proximity === 'NEARBY' ? 'warn' : 'safe';
  const heroTitle = !isLive ? 'Revisando radar histórico' : !userLocation ? 'Activá tu ubicación' : !snapshot.isDataFreshForAlerts ? 'Esperando datos recientes'
    : pointImpactRecentlyClearing ? 'Impacto reciente en tu punto'
      : pointImpactStatus === 'INTENSE_CORE' ? 'Núcleo intenso sobre tu punto'
        : pointImpactStatus === 'STRONG_ECHO' ? 'Eco fuerte sobre tu punto'
          : pointImpactStatus === 'PRECIPITATION' ? 'Precipitación sobre tu punto'
            : focusedAlert?.proximity === 'OVER_AREA' ? 'Tormenta sobre tu zona' : focusedAlert?.proximity === 'APPROACHING' ? focusedAlert.etaMinutes === null ? 'Tormenta se aproxima' : `Llega en ~${focusedAlert.etaMinutes} min` : focusedAlert?.proximity === 'NEARBY' ? `Celda a ${Math.round(focusedAlert.distanceToTargetKm ?? 0)} km` : 'Todo tranquilo';
  const pointDbzForDetails = isLive ? sampledDbz ?? pointImpact.lastDbz : sampledDbz;
  const heroDetails = pointImpactStatus !== 'NONE' || pointImpactRecentlyClearing
    ? `${pointDbzForDetails !== null ? `${pointDbzForDetails} dBZ · ` : ''}${pointImpactRecentlyClearing ? 'última detección en tu punto' : pointImpactStatus === 'INTENSE_CORE' ? 'umbral de núcleo intenso' : pointImpactStatus === 'STRONG_ECHO' ? 'eco fuerte' : 'eco de precipitación'}`
    : focusedCell ? `${focusedCell.currentCore.maxDbz} dBZ · ${focusedCell.directionLabel}${focusedCell.speedKmH === null ? '' : ` a ${Math.round(focusedCell.speedKmH)} km/h`}` : snapshot.statusMessage;
  const pointImpactTitle = pointImpactRecentlyClearing ? 'Impacto reciente en tu punto'
    : pointImpactStatus === 'INTENSE_CORE' ? 'Núcleo intenso sobre tu punto'
      : pointImpactStatus === 'STRONG_ECHO' ? 'Eco fuerte sobre tu punto'
        : pointImpactStatus === 'PRECIPITATION' ? 'Precipitación sobre tu punto' : null;
  const alertPanelTitle = pointImpactTitle
    ?? (focusedAlert?.proximity === 'OVER_AREA' ? 'Núcleo intenso sobre tu zona' : focusedAlert?.proximity === 'APPROACHING' ? 'Núcleo en trayectoria a tu zona' : 'Seguimiento de núcleos intensos');
  const alertPanelBadge = userLocation && isLive && !snapshot.isDataFreshForAlerts ? 'SIN DATOS'
    : pointImpactRecentlyClearing ? 'IMPACTO RECIENTE'
      : pointImpactStatus === 'INTENSE_CORE' ? 'NÚCLEO SOBRE PUNTO'
        : pointImpactStatus === 'STRONG_ECHO' ? 'ECO FUERTE EN PUNTO'
          : pointImpactStatus === 'PRECIPITATION' ? 'ECO EN TU PUNTO'
            : focusedAlert?.proximity === 'OVER_AREA' ? 'SOBRE TU ZONA' : focusedAlert?.proximity === 'APPROACHING' ? 'SE APROXIMA' : 'SIN ALERTA DE NÚCLEO';
  const pointDataUnavailable = userLocation && isLive && !snapshot.isDataFreshForAlerts;
  const alertPanelBadgeClass = pointDataUnavailable ? 'risk-none'
    : pointImpactStatus === 'INTENSE_CORE' ? 'risk-high'
      : pointImpactStatus === 'STRONG_ECHO' || pointImpactRecentlyClearing ? 'risk-moderate'
        : pointImpactStatus === 'PRECIPITATION' ? 'risk-low'
          : focusedAlert?.proximity === 'OVER_AREA' || focusedAlert?.proximity === 'APPROACHING' ? 'risk-high' : 'risk-none';
  const alertPanelEyebrow = pointDataUnavailable ? 'ESTADO DE TU PUNTO'
    : pointImpactRecentlyClearing ? 'IMPACTO RECIENTE · EN CONFIRMACIÓN'
      : pointImpactStatus !== 'NONE' ? 'REFLECTIVIDAD EN TU PUNTO' : 'ALERTA · NÚCLEO INTENSO';
  const previousHeroTone = useRef(heroTone);
  useEffect(() => {
    if (heroTone !== previousHeroTone.current && (heroTone === 'warn' || heroTone === 'danger') && snapshot.isDataFreshForAlerts && isLive && userLocation && typeof navigator.vibrate === 'function') navigator.vibrate(80);
    previousHeroTone.current = heroTone;
  }, [heroTone, snapshot.isDataFreshForAlerts, isLive, userLocation]);
  const onSheetPointerDown = (event: ReactPointerEvent<HTMLElement>) => { sheetDragged.current = false; sheetStartY.current = event.clientY; event.currentTarget.setPointerCapture(event.pointerId); };
  const onSheetPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    if (sheetStartY.current === null) return;
    const delta = event.clientY - sheetStartY.current;
    if (Math.abs(delta) > 28) {
      sheetDragged.current = true;
      setSheetLevel((level) => delta < 0 ? Math.min(2, Math.max(0, level + 1)) as 0 | 1 | 2 : level === 0 ? -1 : Math.max(0, level - 1) as 0 | 1 | 2);
    }
    sheetStartY.current = null;
  };
  const closeDetails = () => setSheetLevel(-1);

  return <main className="app-shell">
    <header className="topbar">
      <a className="brand" href="#"><span className="brand-mark">⌁</span><span><strong>Mendoza Radar</strong><small>MONITOREO METEOROLÓGICO</small></span></a>
      <div className="top-actions"><span className={`status-pill ${STATUS_CLASS[snapshot.status]}`}><i />{snapshot.latestFrame ? `${STATUS_LABEL[snapshot.status]} · ${Math.round(getAgeMinutes(new Date(snapshot.latestFrame.timestampUtc), new Date()))} min` : STATUS_LABEL[snapshot.status]}</span>{installPrompt && <button className="button button-quiet install-button" onClick={() => void installApp()}>Instalar app</button>}<button className="button button-quiet refresh" onClick={() => void ingestion.pollOnce()} disabled={snapshot.isPolling} aria-label="Actualizar radar">{snapshot.isPolling ? 'Actualizando…' : '↻ Actualizar'}</button></div>
    </header>
    <section className="hero-card" data-tone={heroTone} aria-live="polite">
      <div className="hero-copy"><p className="eyebrow">RADAR DCC · MENDOZA</p><h1>{heroTitle}</h1><p>{heroDetails}</p></div>
      {!userLocation && <button type="button" className="button hero-weather" onClick={locateMe} disabled={isLocating}>{isLocating ? 'Buscando…' : '◎ Ubicarme'}</button>}
      {hailCandidate && <span className="risk-badge risk-critical">❄ Potencial granizo</span>}
    </section>
    {sheetLevel === -1 && <button type="button" className="info-fab" onClick={() => setSheetLevel(1)} aria-label="Abrir información del radar"><span aria-hidden="true">☰</span><b>Detalles</b></button>}
    <section className="dashboard">
      <div className="map-panel">
        <div className="map-heading"><div><p className="eyebrow">RADAR DCC · MENDOZA</p><h1>Reflectividad <span>dBZ</span></h1></div><div className="frame-time"><span className="live-dot" />{activeTime}<small>{snapshot.latestFrame ? `Último dato ${formatAgeLabelEs(getAgeMinutes(new Date(snapshot.latestFrame.timestampUtc), new Date()))}` : 'Sin imágenes disponibles'}</small></div></div>
        <RadarMap imageUrl={previewUrl} cells={mapCells} precipitationCells={precipitationMapCells} imageDimensions={activeFrameDimensions} selectedCellId={focusedCell?.cellId ?? selectedCell?.cellId ?? null} onSelect={selectCell} userLocation={userLocation} pickLocation={pickLocation} onMapPick={handleMapPick} projection={isLive && focusedAlert && focusedCell && focusedCell.speedKmH !== null && focusedCell.speedKmH >= MIN_APPROACH_SPEED_KMH && !focusedCell.isStationary && focusedCell.bearingDeg !== null ? focusedAlert.projection : null} projectionStart={focusedCell?.positionGeo ?? null} centerVersion={centerVersion} />
        {userLocation && <button className="center-button" type="button" onClick={() => setCenterVersion((version) => version + 1)} aria-label="Centrar mapa en mi ubicación">◎ <span>Centrar</span></button>}
        <div className="map-legend"><span><i className="legend-echo" />Ecos de precipitación</span><span><i className="legend-footprint" />Huella ≥20 dBZ</span><span><i className="legend-cell" />Núcleo identificado</span><span className="legend-scale"><small className="scale-low">10</small><i /><i /><i /><i /><i /><small className="scale-high">60+</small><small className="scale-caption">10 — 60+ dBZ</small></span></div>
        <div className="timeline">
          <div className="timeline-label"><span>{isLive ? 'EN VIVO' : isPlaying ? 'REPRODUCIENDO' : 'HISTÓRICO'}</span><span className="timeline-current">{activeFrame ? activeTime : '—'}</span><span>{processed.length ? `${selectedIndex + 1} / ${processed.length}` : '— / —'}</span></div>
          <input aria-label="Seleccionar imagen de radar" type="range" min="0" max={Math.max(0, processed.length - 1)} value={Math.max(0, selectedIndex)} onChange={(event) => seekFrame(Number(event.target.value))} disabled={processed.length < 2} />
          <div className="timeline-times"><span>{processed[0] ? formatMendozaClock(new Date(processed[0].timestampUtc), defaultRadarConfig.localTimezone) : '—'}</span><span>{processed.at(-1) ? formatMendozaClock(new Date(processed.at(-1)!.timestampUtc), defaultRadarConfig.localTimezone) : '—'}</span></div>
          <div className="playback-controls"><button type="button" className="play-button" onClick={togglePlayback} disabled={processed.length < 2}>{isPlaying ? 'Ⅱ Pausar' : '▶ Reproducir'}</button><label>Velocidad <select aria-label="Velocidad de animación" value={playbackRate} onChange={(event) => setPlaybackRate(Number(event.target.value))}><option value={0.5}>0.5×</option><option value={1}>1×</option><option value={2}>2×</option></select></label><button type="button" className="live-button" onClick={goLive} disabled={isLive && !isPlaying}>IR A ACTUAL</button><small>{processed.length} imágenes · {historyMinutes} min cubiertos</small></div>
          {!isLive && <p className="historical-note">Estás viendo historial. Las alertas sonoras están pausadas.</p>}
        </div>
      </div>
      <aside className={`side-panel ${sheetLevel === -1 ? 'sheet-closed' : sheetLevel === 0 ? 'sheet-peek' : sheetLevel === 1 ? 'sheet-medium' : 'sheet-expanded'}`}>
        <div className="sheet-handle"><button type="button" className="sheet-handle-button" aria-label="Cambiar altura del panel de información" onPointerDown={onSheetPointerDown} onPointerUp={onSheetPointerUp} onClick={() => { if (sheetDragged.current) { sheetDragged.current = false; return; } setSheetLevel((level) => level < 0 ? 0 : level === 2 ? -1 : (level + 1) as 0 | 1 | 2); }}><i /></button><button type="button" className="sheet-close" onClick={closeDetails} aria-label="Cerrar información">×</button></div>
        <section className="panel-card peek-summary"><b>{heroTitle}</b>{hailCandidate && <span className="risk-badge risk-critical">❄ Granizo</span>}<small>{heroDetails}</small></section>
        <section className="panel-card operational"><div className="card-title"><div><p className="eyebrow">ESTADO DEL SERVICIO</p><h2>{STATUS_LABEL[snapshot.status]}</h2></div><span className={`status-icon ${STATUS_CLASS[snapshot.status]}`}>{snapshot.status === 'ONLINE' ? '✓' : '!'}</span></div><p className="muted">{snapshot.statusMessage}</p><div className="operational-meta"><span>Actualizado <b>{latestLabel}</b></span><span>Almacenados <b>{snapshot.storedFrameCount} cuadros</b></span></div>{snapshot.lastError && <p className="inline-error">{snapshot.lastError}</p>}</section>
        <section className="panel-card location-card">
          <div className="section-heading"><div><p className="eyebrow">REFERENCIA PARA ALERTAS</p><h2>Tu ubicación</h2></div><span className={`location-dot ${userLocation ? 'located' : ''}`} /></div>
          <p className="muted">{locationMessage}</p>
          {userLocation && <p className="location-reflectivity">{pointObservation}<small>{activeTime}{!isLive ? ' · histórico' : ''}</small></p>}
          <div className="location-actions"><button type="button" className="button" onClick={locateMe} disabled={isLocating}>{isLocating ? 'Buscando…' : '◎ Ubicarme'}</button><button type="button" className="button" onClick={() => setPickLocation((active) => !active)}>{pickLocation ? 'Cancelar selección' : 'Marcar en mapa'}</button></div>
          {userLocation && <div className="location-details"><b>{userLocation.source === 'gps' ? 'GPS' : 'Punto manual'} · {userLocation.point.lat.toFixed(4)}, {userLocation.point.lon.toFixed(4)}</b>{userLocation.accuracyMeters > 0 && <span>Precisión ±{Math.round(userLocation.accuracyMeters)} m</span>}<button type="button" onClick={() => { setUserLocation(null); clearStoredLocation(); setLocationMessage('Ubicación quitada de este dispositivo.'); }}>Quitar ubicación</button></div>}
          {pickLocation && <p className="pick-hint">Pulsa sobre el mapa para fijar tu zona.</p>}
          <label className="remember-toggle"><input type="checkbox" checked={rememberLocation} onChange={(event) => toggleRememberLocation(event.target.checked)} /> Recordar mi ubicación en este dispositivo</label>
          <small className="privacy-note">{rememberLocation ? 'La ubicación se guarda solo en este dispositivo para ubicarte al abrir la app; nunca se envía.' : 'La ubicación se mantiene solo en esta sesión; no se guarda ni se envía.'}</small>
        </section>
        <section className="panel-card cells-card"><div className="section-heading"><div><p className="eyebrow">ANÁLISIS EN VIVO</p><h2>Celdas detectadas <span className="count">{listCells.length}</span></h2>{userLocation && <small className="muted">a menos de {INTEREST_RADIUS_KM} km de tu ubicación{farCellCount > 0 && !showFarCells ? ` · ${farCellCount} más lejos ocultas` : ''}</small>}</div></div>{listCells.length === 0 ? <div className="empty-state"><span>◌</span><p>{tracks.length === 0 ? 'No hay núcleos activos en este cuadro.' : `No hay celdas a menos de ${INTEREST_RADIUS_KM} km de tu ubicación.`}</p><small>{tracks.length === 0 ? 'La detección requiere ecos de reflectividad sostenidos.' : 'El radar sigue mostrando las tormentas más lejanas.'}</small></div> : <><div className="cell-list">{(showAllCells ? listCells : listCells.slice(0, 5)).map((cell) => <button key={cell.cellId} className={`cell-row ${selectedCell?.cellId === cell.cellId ? 'selected' : ''}`} onClick={() => setSelectedCellId(cell.cellId)}><span className="cell-symbol">✳</span><span className="cell-info"><b>{cell.cellId.replace('_', ' ').toUpperCase()}</b><small>{cell.directionLabel} · {cell.speedKmH === null ? 'sin vector' : `${Math.round(cell.speedKmH)} km/h`}</small></span><span className="dbz-value">{cell.currentCore.maxDbz}<small>dBZ</small></span></button>)}</div>{listCells.length > 5 && <button className="button all-cells" onClick={() => setShowAllCells((value) => !value)}>{showAllCells ? 'Ver menos' : 'Ver todas las celdas'}</button>}</>}{userLocation && (farCellCount > 0 || showFarCells) && <button className="button all-cells" onClick={() => setShowFarCells((value) => !value)}>{showFarCells ? 'Ocultar celdas lejanas' : `Mostrar ${farCellCount} celdas más lejanas`}</button>}</section>
        <section className="panel-card precipitation-card">
          <div className="section-heading"><div><p className="eyebrow">SEGUIMIENTO DE PRECIPITACIÓN</p><h2>Huella del eco</h2></div><span className={`risk-badge ${hasDirectPrecipitationEcho || precipitationAssessment.status === 'OVER_AREA' ? 'risk-moderate' : precipitationAssessment.status === 'APPROACHING' ? 'risk-low' : 'risk-none'}`}>{userLocation && isLive && !snapshot.isDataFreshForAlerts ? 'SIN DATOS' : hasDirectPrecipitationEcho || precipitationAssessment.status === 'OVER_AREA' ? 'EN TU PUNTO' : precipitationAssessment.status === 'APPROACHING' ? 'SE ACERCA' : precipitationAssessment.status === 'NEARBY' ? 'CERCA' : 'SIN ECO'}</span></div>
          {!userLocation ? <p className="muted">Marca tu ubicación para evaluar si la huella de precipitación la alcanza.</p>
            : isLive && !snapshot.isDataFreshForAlerts
              ? <p className="muted">Sin datos recientes para evaluar la huella actual{sampledDbz !== null && sampledDbz >= 20 ? `; la última imagen marcaba ${sampledDbz} dBZ en tu punto` : ''}.</p>
              : hasDirectPrecipitationEcho
              ? <p className="situation situation-over_area">Eco de {sampledDbz} dBZ detectado en el píxel de tu ubicación. {precipitationAssessment.persistent ? 'La huella aparece en más de un cuadro.' : 'Observado en este cuadro; la persistencia aún no está confirmada.'}</p>
              : precipitationAssessment.status === 'OVER_AREA'
                ? <p className="situation situation-over_area">La huella de precipitación cubre tu punto{precipitationAssessment.persistent ? ' y persiste entre cuadros' : ' en este cuadro'}.</p>
                : precipitationAssessment.status === 'APPROACHING'
                  ? <p className="cell-situation situation-approaching">Una huella de precipitación persistente se proyecta sobre tu zona en aproximadamente {precipitationAssessment.etaMinutes} min. Distancia actual del centro: {precipitationAssessment.distanceKm?.toFixed(1)} km.</p>
                  : precipitationAssessment.status === 'NEARBY'
                    ? <p className="cell-situation situation-nearby">Hay una huella de precipitación a {precipitationAssessment.distanceKm?.toFixed(1)} km, sin trayectoria confirmada hacia tu punto.</p>
                    : <p className="muted">No se detecta una huella de precipitación sobre tu punto ni una proyección fiable hacia él.</p>}
          <p className="muted">Contorno basado en ecos ≥20 dBZ. La proyección traslada la forma observada; requiere que alcance tu punto y no estima crecimiento, lluvia en superficie ni potencial de granizo.</p>
          {!isLive && <small className="observation-time">Lectura histórica · {activeTime}; sin notificación sonora.</small>}
        </section>
        <section className="panel-card risk-card">
          <div className="section-heading"><div><p className="eyebrow">{alertPanelEyebrow}</p><h2>{alertPanelTitle}</h2></div><span className={`risk-badge ${alertPanelBadgeClass}`}>{alertPanelBadge}</span></div>
          {!isLive && <p className="historical-note">Lectura retrospectiva del frame {selectedIndex + 1}/{processed.length}; no activa sonidos. <button type="button" onClick={goLive}>IR A ACTUAL</button></p>}
          {userLocation && <p className={`situation ${directPointRisk !== 'NONE' ? 'situation-over_area' : 'situation-unknown'}`}>{pointObservation}<small className="observation-time">Reflectividad puntual · {activeTime}</small></p>}
          {focusedAlert && focusedCell ? <><p className={`cell-situation situation-${focusedAlert.proximity.toLowerCase()}`}>{!isLive && 'Histórico · '}{userLocation ? `Seguimiento ${focusedCell.cellId}: ${cellSituation}` : cellSituation}</p>{focusedAlert.distanceToTargetKm !== null && <p className="distance-note">Distancia estimada del núcleo: {focusedAlert.distanceToTargetKm.toFixed(1)} km</p>}<div className="projection-row">{focusedAlert.projection.positions.map((position) => <div key={position.minutes}><small>+{position.minutes} min</small><b>{userLocation ? `${calculateDistanceKm(position.center, userLocation.point).toFixed(1)} km` : `${position.center.lat.toFixed(2)}°, ${position.center.lon.toFixed(2)}°`}</b><span>{userLocation ? 'distancia estimada del núcleo' : `±${Math.round(position.radiusKm)} km`}{userLocation ? ` · ±${Math.round(position.radiusKm)} km` : ''}</span></div>)}</div><div className="confidence-row"><span>Confianza del seguimiento</span><b>{focusedAlert.confidence === 'HIGH' ? 'Alta' : focusedAlert.confidence === 'MEDIUM' ? 'Media' : 'Baja'}</b></div></> : !userLocation && <p className="muted">Activa tu ubicación para ver si una tormenta se acerca a tu zona.</p>}
          {pointImpactRecentlyClearing && <p className="muted">No se detectó eco en este cuadro. Mantengo el aviso hasta confirmar su ausencia en un segundo cuadro consecutivo.</p>}
          {userLocation && !focusedAlert && pointImpactStatus === 'NONE' && !pointImpactRecentlyClearing && <p className="muted">{!isLive ? 'Vuelve a la imagen actual para consultar la aproximación.' : !snapshot.isDataFreshForAlerts ? 'Sin datos recientes para evaluar una aproximación.' : 'No hay celdas detectadas que se proyecten hacia tu zona en los próximos 45 minutos.'}</p>}
          <p className="muted">La trayectoria es una estimación lineal, no un pronóstico garantizado.</p>
        </section>
        <section className="panel-card hail-card">
          <div className="section-heading"><div><p className="eyebrow">ALERTA 2 · GRANIZO</p><h2>Reflectividad y trayectoria</h2></div><span className={`risk-badge ${hailCandidate ? 'risk-critical' : hailFootprintWatch || hailInsufficient ? 'risk-moderate' : 'risk-none'}`}>{hailCandidate ? 'POTENCIAL' : hailFootprintWatch || hailInsufficient ? 'VIGILANCIA' : 'SIN SEÑAL'}</span></div>
          {!userLocation ? <p className="muted">Marca tu ubicación para saber si una celda con señal de potencial granicero podría afectar tu zona.</p>
            : !snapshot.isDataFreshForAlerts ? <p className="muted">Sin datos recientes: no se puede evaluar una señal actual de potencial granicero.</p>
              : hailCandidate && hailCell ? <><p className="hail-message"><b>{hailCandidate.cellId}</b>: núcleo de {hailCell.currentCore.maxDbz} dBZ, detectado en {hailCell.history.length} cuadros. {hailCandidate.proximity === 'OVER_AREA' ? 'La celda está sobre tu zona.' : hailCandidate.proximity === 'APPROACHING' ? `Se proyecta hacia tu zona${hailCandidate.etaMinutes !== null ? ` en ~${hailCandidate.etaMinutes} min` : ''}.` : `Está a ${Math.round(hailCandidate.distanceToTargetKm ?? 0)} km de tu zona.`}</p><p className="muted">Indicio de potencial granicero por reflectividad persistente ≥{DEFAULT_ALERT_CONFIG.hailPotentialDbz} dBZ. El radar no confirma que esté cayendo granizo.</p>{!isLive && <small className="observation-time">Lectura retrospectiva; sin notificación sonora.</small>}</>
                : hailFootprintWatch && precipitationAssessment.cell ? <><p className="hail-message">La misma huella de precipitación que {precipitationAssessment.status === 'OVER_AREA' ? 'alcanza tu punto' : `se proyecta hacia tu punto${precipitationAssessment.etaMinutes !== null ? ` en ~${precipitationAssessment.etaMinutes} min` : ''}`} contiene un eco de {precipitationAssessment.cell.currentCore.maxDbz} dBZ, con ≥{DEFAULT_ALERT_CONFIG.hailPotentialDbz} dBZ en al menos 2 de los últimos 3 cuadros. El núcleo intenso no necesita cruzar exactamente tu ubicación para activar esta vigilancia.</p><p className="muted">Es una vigilancia por reflectividad en la tormenta asociada, no una probabilidad calculada ni confirmación de granizo en superficie.</p>{!isLive && <small className="observation-time">Lectura retrospectiva; sin notificación sonora.</small>}</>
                : hailInsufficient && hailInsufficientCell ? <p className="hail-message">La celda {hailInsufficient.cellId} alcanzó {hailInsufficientCell.currentCore.maxDbz} dBZ, pero aún faltan observaciones o confianza para valorar si persiste la señal.</p>
                  : <p className="muted">{!isLive ? 'En este cuadro histórico no se detecta una señal persistente de reflectividad ' : 'No se detecta una señal persistente de reflectividad '}≥{DEFAULT_ALERT_CONFIG.hailPotentialDbz} dBZ en celdas próximas que se acerquen a tu zona.</p>}
        </section>
        {ENABLE_WEATHER_WIDGETS && <section className="panel-card weather-slot" aria-label="Métricas meteorológicas"><h2>Pronóstico y condiciones</h2><div className="weather-hours"><b>Pronóstico por hora</b><div /></div><div className="weather-metrics"><b>Viento</b><b>Humedad</b><b>Presión</b><b>Punto de rocío</b></div></section>}
        {installPrompt && <button type="button" className="button panel-install" onClick={() => void installApp()}>Instalar app</button>}
        <section className="panel-card sound-card"><div><b>Alertas sonoras</b><small>Eco fuerte en el punto, aproximación e indicio granicero</small></div><button className={`toggle ${soundEnabled ? 'on' : ''}`} aria-label="Alternar sonido" aria-pressed={soundEnabled} onClick={() => setSoundEnabled(!soundEnabled)}><i /></button></section>
        <footer className="panel-card sheet-source"><b>Fuente: Dirección de Contingencias Climáticas de Mendoza</b><span>Las trayectorias son estimaciones lineales; no son pronósticos oficiales.</span></footer>
      </aside>
    </section>
    <footer className="app-footer"><span>Fuente: Dirección de Contingencias Climáticas de Mendoza</span><span>Las proyecciones son estimaciones, no pronósticos oficiales.</span></footer>
  </main>;
}

interface BeforeInstallPromptEvent extends Event { prompt(): Promise<void>; }
export default App;

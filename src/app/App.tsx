import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { defaultRadarConfig } from '../config/radarConfig';
import { DEFAULT_RADAR_BOUNDS, type GeoPoint } from '../services/geography';
import { ImageProcessorClient } from '../services/processor/ImageProcessorClient';
import type { ProcessedRadarFrame } from '../services/processor/ImageProcessor';
import { AlertEngine, DEFAULT_ALERT_CONFIG, SoundAlertPlayer, type CellAlert } from '../services/alerts';
import { trackCellSequence } from '../services/tracking/CellTracker';
import { RadarIngestion } from '../services/radar/RadarIngestion';
import { RadarStorage } from '../services/radar/RadarStorage';
import type { RadarFrameMetadata, RadarIngestionSnapshot, RadarOperationalStatus } from '../types/radar';
import { formatMendozaClock, formatAgeLabelEs, getAgeMinutes } from '../utils/time';

const STATUS_LABEL: Record<RadarOperationalStatus, string> = { ONLINE: 'En vivo', DELAYED: 'Con demora', OFFLINE: 'Sin datos', ERROR: 'Error de conexión' };
const STATUS_CLASS: Record<RadarOperationalStatus, string> = { ONLINE: 'status-online', DELAYED: 'status-delayed', OFFLINE: 'status-offline', ERROR: 'status-error' };
const radarOrigin: GeoPoint = { lat: -34, lon: -68 };

interface UserLocation { point: GeoPoint; accuracyMeters: number; source: 'gps' | 'manual'; }
interface LocationReflectivity { frameId: string; status: 'loading' | 'sampled' | 'error'; dbz: number | null; }

function RadarMap({ imageUrl, cells, selectedCellId, onSelect, userLocation, pickLocation, onMapPick }: { imageUrl: string | null; cells: ReturnType<typeof trackCellSequence>[number]['activeCells']; selectedCellId: string | null; onSelect: (id: string) => void; userLocation: UserLocation | null; pickLocation: boolean; onMapPick: (point: GeoPoint) => void }) {
  const mapRef = useRef<L.Map | null>(null);
  const overlayRef = useRef<L.ImageOverlay | null>(null);
  const cellsLayerRef = useRef<L.LayerGroup | null>(null);
  const locationLayerRef = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    const node = document.getElementById('radar-map');
    if (!node) return;
    const map = L.map(node, { zoomControl: false, preferCanvas: true }).setView([-33.2, -68], 6);
    node.dataset.mapZoom = String(map.getZoom());
    map.on('zoomend', () => { node.dataset.mapZoom = String(map.getZoom()); });
    L.control.zoom({ position: 'bottomright' }).addTo(map);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors', maxZoom: 19, maxNativeZoom: 19 }).addTo(map);
    cellsLayerRef.current = L.layerGroup().addTo(map);
    locationLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    return () => { map.remove(); mapRef.current = null; overlayRef.current = null; cellsLayerRef.current = null; locationLayerRef.current = null; };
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
      L.circleMarker([cell.positionGeo.lat, cell.positionGeo.lon], { radius: selected ? 9 : 6, color: selected ? '#fbbf24' : '#7dd3fc', fillColor: selected ? '#f59e0b' : '#0ea5e9', fillOpacity: 0.9, weight: 2 })
        .bindTooltip(`${cell.currentCore.maxDbz} dBZ`, { direction: 'top' }).on('click', () => onSelect(cell.cellId)).addTo(layer);
    }
    L.circleMarker([radarOrigin.lat, radarOrigin.lon], { radius: 4, color: '#fff', fillColor: '#fff', fillOpacity: 1, weight: 1 }).bindTooltip('Radar DCC').addTo(layer);
  }, [cells, selectedCellId, onSelect]);

  useEffect(() => {
    const layer = locationLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    if (!userLocation) return;
    const { point, accuracyMeters, source } = userLocation;
    mapRef.current?.panTo([point.lat, point.lon], { animate: true });
    if (accuracyMeters > 0) L.circle([point.lat, point.lon], { radius: accuracyMeters, color: '#f472b6', fillColor: '#f472b6', fillOpacity: 0.08, weight: 1, dashArray: '4 5' }).addTo(layer);
    L.circleMarker([point.lat, point.lon], { radius: 8, color: '#fff', fillColor: '#ec4899', fillOpacity: 1, weight: 2 })
      .bindTooltip(source === 'gps' ? 'Tu ubicación' : 'Punto elegido', { direction: 'top' }).addTo(layer);
  }, [userLocation]);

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
  const [locationMessage, setLocationMessage] = useState('La ubicación solo se consulta cuando pulsas el botón.');
  const [isLocating, setIsLocating] = useState(false);
  const [pickLocation, setPickLocation] = useState(false);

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
  activeFrameIdRef.current = activeFrame?.frameId ?? null;
  isLiveRef.current = isLive;
  const trackingHistory = useMemo(() => processed.length ? trackCellSequence(processed) : [], [processed]);
  const tracks = trackingHistory[selectedIndex]?.activeCells ?? [];
  const selectedCell = tracks.find((cell) => cell.cellId === selectedCellId) ?? tracks[0] ?? null;
  const selectCell = useCallback((id: string) => setSelectedCellId(id), []);
  const alerts = useMemo(() => alertEngine.evaluate(tracks, { radarFresh: snapshot.isDataFreshForAlerts && isLive, referencePoint: userLocation?.point ?? null, referenceAccuracyKm: userLocation ? userLocation.accuracyMeters / 1000 : 0 }), [alertEngine, tracks, snapshot.isDataFreshForAlerts, userLocation, isLive]);
  const selectedCellAlert = alerts.find((alert) => alert.cellId === selectedCell?.cellId) ?? null;
  const proximityOrder: Record<CellAlert['proximity'], number> = { OVER_AREA: 0, APPROACHING: 1, NEARBY: 2, RECEDING: 3, OUTSIDE: 4, UNKNOWN: 5 };
  const focusedAlert = userLocation
    ? [...alerts].sort((a, b) => proximityOrder[a.proximity] - proximityOrder[b.proximity] || alertEngine.getRiskRank(b.risk) - alertEngine.getRiskRank(a.risk) || (a.distanceToTargetKm ?? Infinity) - (b.distanceToTargetKm ?? Infinity))[0] ?? selectedCellAlert
    : selectedCellAlert;
  const focusedCell = tracks.find((cell) => cell.cellId === focusedAlert?.cellId) ?? selectedCell;
  const sampledDbz = locationReflectivity !== null && locationReflectivity.frameId === activeFrame?.frameId && locationReflectivity.status === 'sampled' ? locationReflectivity.dbz : null;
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
    if (!soundEnabled || !snapshot.isDataFreshForAlerts || !userLocation || !isLive) return;
    for (const alert of alerts) {
      if (alert.risk !== 'NONE' && (alert.proximity === 'OVER_AREA' || alert.proximity === 'APPROACHING') && alertEngine.shouldNotify(alert)) void soundPlayer.play();
    }
  }, [alerts, alertEngine, soundEnabled, snapshot.isDataFreshForAlerts, soundPlayer, userLocation, isLive]);

  useEffect(() => {
    if (!isPlaying || processed.length < 2) return;
    if (selectedIndex >= processed.length - 1) { setIsPlaying(false); return; }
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

  async function installApp() { if (!installPrompt) return; await installPrompt.prompt(); setInstallPrompt(null); }

  function locateMe() {
    if (!navigator.geolocation) { setLocationMessage('Este navegador no ofrece geolocalización. Puedes marcar un punto en el mapa.'); return; }
    setIsLocating(true);
    setLocationMessage('Solicitando permiso de ubicación…');
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setUserLocation({ point: { lat: coords.latitude, lon: coords.longitude }, accuracyMeters: coords.accuracy, source: 'gps' });
        setLocationMessage(`Ubicación obtenida con precisión aproximada de ${Math.round(coords.accuracy)} m.`);
        setIsLocating(false);
        setPickLocation(false);
      },
      (error) => {
        const message = error.code === error.PERMISSION_DENIED ? 'Permiso denegado. Puedes elegir tu ubicación directamente en el mapa.' : 'No se pudo obtener la ubicación. Puedes elegir un punto en el mapa.';
        setLocationMessage(message);
        setIsLocating(false);
      },
      { enableHighAccuracy: true, maximumAge: 30_000, timeout: 15_000 }
    );
  }

  const handleMapPick = useCallback((point: GeoPoint) => {
    setUserLocation({ point, accuracyMeters: 0, source: 'manual' });
    setLocationMessage('Punto elegido manualmente en el mapa.');
    setPickLocation(false);
  }, []);

  function seekFrame(index: number) { setIsPlaying(false); setIsLive(false); setSelectedIndex(index); }
  function goLive() { setIsPlaying(false); setIsLive(true); setSelectedIndex(processed.length - 1); }
  function togglePlayback() {
    if (!processed.length) return;
    setIsLive(false);
    if (selectedIndex >= processed.length - 1) setSelectedIndex(0);
    setIsPlaying((playing) => !playing);
  }

  const cellSituation = focusedAlert?.proximity === 'OVER_AREA'
    ? 'La celda detectada ya alcanza tu zona.'
    : focusedAlert?.proximity === 'APPROACHING'
      ? `La celda ${focusedAlert.cellId} se aproxima${focusedAlert.etaMinutes !== null ? ` · ETA estimada: ~${focusedAlert.etaMinutes} min` : ''}.`
      : focusedAlert?.proximity === 'RECEDING'
        ? 'La celda se está alejando de tu ubicación.'
        : focusedAlert?.proximity === 'NEARBY'
          ? 'La celda está cerca, sin proyección clara hacia tu zona.'
          : focusedAlert?.proximity === 'OUTSIDE'
            ? 'La proyección actual no alcanza tu zona en 45 minutos.'
          : !isLive
              ? 'Frame histórico: vuelve al actual para evaluar alertas en vivo.'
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
              : `Eco débil de ${sampledDbz} dBZ en tu punto; debajo del umbral inicial de ${DEFAULT_ALERT_CONFIG.minDbz} dBZ. Los núcleos seguidos se identifican desde 45 dBZ.`
        : 'Sin eco detectable en el píxel exacto de tu ubicación.';

  return <main className="app-shell">
    <header className="topbar">
      <a className="brand" href="#"><span className="brand-mark">⌁</span><span><strong>Mendoza Radar</strong><small>MONITOREO METEOROLÓGICO</small></span></a>
      <div className="top-actions"><span className={`status-pill ${STATUS_CLASS[snapshot.status]}`}><i />{STATUS_LABEL[snapshot.status]}</span>{installPrompt && <button className="button button-quiet" onClick={() => void installApp()}>Instalar app</button>}<button className="button button-quiet refresh" onClick={() => void ingestion.pollOnce()} disabled={snapshot.isPolling} aria-label="Actualizar radar">{snapshot.isPolling ? 'Actualizando…' : '↻ Actualizar'}</button></div>
    </header>
    <section className="dashboard">
      <div className="map-panel">
        <div className="map-heading"><div><p className="eyebrow">RADAR DCC · MENDOZA</p><h1>Reflectividad <span>dBZ</span></h1></div><div className="frame-time"><span className="live-dot" />{activeTime}<small>{snapshot.latestFrame ? `Último dato ${formatAgeLabelEs(getAgeMinutes(new Date(snapshot.latestFrame.timestampUtc), new Date()))}` : 'Sin imágenes disponibles'}</small></div></div>
        <RadarMap imageUrl={previewUrl} cells={tracks} selectedCellId={selectedCell?.cellId ?? null} onSelect={selectCell} userLocation={userLocation} pickLocation={pickLocation} onMapPick={handleMapPick} />
        <div className="map-legend"><span><i className="legend-echo" />Ecos de precipitación</span><span><i className="legend-cell" />Núcleo identificado</span><span className="legend-scale"><i /><i /><i /><i /><i /><small>10 — 60+ dBZ</small></span></div>
        <div className="timeline">
          <div className="timeline-label"><span>SECUENCIA · {isLive ? 'EN VIVO' : isPlaying ? 'REPRODUCIENDO HISTORIAL' : 'HISTÓRICO'}</span><span>{processed.length ? `${selectedIndex + 1} / ${processed.length}` : 'Cargando cuadros…'}</span></div>
          <input aria-label="Seleccionar imagen de radar" type="range" min="0" max={Math.max(0, processed.length - 1)} value={Math.max(0, selectedIndex)} onChange={(event) => seekFrame(Number(event.target.value))} disabled={processed.length < 2} />
          <div className="timeline-times"><span>{processed[0] ? formatMendozaClock(new Date(processed[0].timestampUtc), defaultRadarConfig.localTimezone) : '—'}</span><span>{processed.at(-1) ? formatMendozaClock(new Date(processed.at(-1)!.timestampUtc), defaultRadarConfig.localTimezone) : '—'}</span></div>
          <div className="playback-controls"><button type="button" className="play-button" onClick={togglePlayback} disabled={processed.length < 2}>{isPlaying ? 'Ⅱ Pausar' : '▶ Reproducir'}</button><label>Velocidad <select aria-label="Velocidad de animación" value={playbackRate} onChange={(event) => setPlaybackRate(Number(event.target.value))}><option value={0.5}>0.5×</option><option value={1}>1×</option><option value={2}>2×</option></select></label><button type="button" className="live-button" onClick={goLive} disabled={isLive && !isPlaying}>IR A ACTUAL</button><small>{processed.length} imágenes · {historyMinutes} min cubiertos</small></div>
          {!isLive && <p className="historical-note">Estás viendo historial. Las alertas sonoras están pausadas.</p>}
        </div>
      </div>
      <aside className="side-panel">
        <section className="panel-card operational"><div className="card-title"><div><p className="eyebrow">ESTADO DEL SERVICIO</p><h2>{STATUS_LABEL[snapshot.status]}</h2></div><span className={`status-icon ${STATUS_CLASS[snapshot.status]}`}>{snapshot.status === 'ONLINE' ? '✓' : '!'}</span></div><p className="muted">{snapshot.statusMessage}</p><div className="operational-meta"><span>Actualizado <b>{latestLabel}</b></span><span>Almacenados <b>{snapshot.storedFrameCount} cuadros</b></span></div>{snapshot.lastError && <p className="inline-error">{snapshot.lastError}</p>}</section>
        <section className="panel-card location-card">
          <div className="section-heading"><div><p className="eyebrow">REFERENCIA PARA ALERTAS</p><h2>Tu ubicación</h2></div><span className={`location-dot ${userLocation ? 'located' : ''}`} /></div>
          <p className="muted">{locationMessage}</p>
          {userLocation && <p className="location-reflectivity">{pointObservation}<small>{activeTime}{!isLive ? ' · histórico' : ''}</small></p>}
          <div className="location-actions"><button type="button" className="button" onClick={locateMe} disabled={isLocating}>{isLocating ? 'Buscando…' : '◎ Ubicarme'}</button><button type="button" className="button" onClick={() => setPickLocation((active) => !active)}>{pickLocation ? 'Cancelar selección' : 'Marcar en mapa'}</button></div>
          {userLocation && <div className="location-details"><b>{userLocation.source === 'gps' ? 'GPS' : 'Punto manual'} · {userLocation.point.lat.toFixed(4)}, {userLocation.point.lon.toFixed(4)}</b>{userLocation.accuracyMeters > 0 && <span>Precisión ±{Math.round(userLocation.accuracyMeters)} m</span>}<button type="button" onClick={() => { setUserLocation(null); setLocationMessage('Ubicación quitada. La ubicación no se guarda en el dispositivo.'); }}>Quitar ubicación</button></div>}
          {pickLocation && <p className="pick-hint">Pulsa sobre el mapa para fijar tu zona.</p>}
          <small className="privacy-note">La ubicación se mantiene solo en esta sesión; no se guarda ni se envía.</small>
        </section>
        <section className="panel-card"><div className="section-heading"><div><p className="eyebrow">ANÁLISIS EN VIVO</p><h2>Celdas detectadas <span className="count">{tracks.length}</span></h2></div></div>{tracks.length === 0 ? <div className="empty-state"><span>◌</span><p>No hay núcleos activos en este cuadro.</p><small>La detección requiere ecos de reflectividad sostenidos.</small></div> : <div className="cell-list">{tracks.map((cell) => <button key={cell.cellId} className={`cell-row ${selectedCell?.cellId === cell.cellId ? 'selected' : ''}`} onClick={() => setSelectedCellId(cell.cellId)}><span className="cell-symbol">✳</span><span className="cell-info"><b>{cell.cellId.replace('_', ' ').toUpperCase()}</b><small>{cell.directionLabel} · {cell.speedKmH === null ? 'sin vector' : `${Math.round(cell.speedKmH)} km/h`}</small></span><span className="dbz-value">{cell.currentCore.maxDbz}<small>dBZ</small></span></button>)}</div>}</section>
        <section className="panel-card risk-card">
          <div className="section-heading"><div><p className="eyebrow">SITUACIÓN · PROYECCIÓN 45 MIN</p><h2>{directPointRisk !== 'NONE' ? `Eco sobre tu ubicación: ${sampledDbz} dBZ` : focusedAlert && focusedAlert.risk !== 'NONE' ? `Riesgo de celda: ${focusedAlert.risk.toLowerCase()}` : 'Sin alerta actual en tu punto'}</h2></div><span className={`risk-badge risk-${(directPointRisk !== 'NONE' ? directPointRisk : focusedAlert?.risk ?? 'NONE').toLowerCase()}`}>{directPointRisk !== 'NONE' ? directPointRisk : focusedAlert?.risk ?? '—'}</span></div>
          {!isLive && <p className="historical-note">Estás viendo el frame {selectedIndex + 1}/{processed.length}. Las alertas actuales se evalúan en el frame más reciente. <button type="button" onClick={goLive}>IR A ACTUAL</button></p>}
          {userLocation && <p className={`situation ${directPointRisk !== 'NONE' ? 'situation-over_area' : 'situation-unknown'}`}>{pointObservation}<small className="observation-time">Frame: {activeTime}</small></p>}
          {focusedAlert && focusedCell ? <><p className={`cell-situation situation-${focusedAlert.proximity.toLowerCase()}`}>{userLocation ? `Seguimiento ${focusedCell.cellId}: ${cellSituation}` : cellSituation}</p>{focusedAlert.distanceToTargetKm !== null && <p className="distance-note">Distancia estimada del núcleo: {focusedAlert.distanceToTargetKm.toFixed(1)} km</p>}<div className="projection-row">{focusedAlert.projection.positions.map((position) => <div key={position.minutes}><small>+{position.minutes} min</small><b>{position.center.lat.toFixed(2)}°, {position.center.lon.toFixed(2)}°</b><span>±{Math.round(position.radiusKm)} km</span></div>)}</div><div className="confidence-row"><span>Confianza del seguimiento</span><b>{focusedAlert.confidence === 'HIGH' ? 'Alta' : focusedAlert.confidence === 'MEDIUM' ? 'Media' : 'Baja'}</b></div></> : !userLocation && <p className="muted">Activa tu ubicación para ver si una tormenta se acerca a tu zona.</p>}
        </section>
        <section className="panel-card sound-card"><div><b>Alertas sonoras</b><small>Requiere habilitación del navegador</small></div><button className={`toggle ${soundEnabled ? 'on' : ''}`} aria-label="Alternar sonido" aria-pressed={soundEnabled} onClick={() => setSoundEnabled(!soundEnabled)}><i /></button></section>
      </aside>
    </section>
    <footer className="app-footer"><span>Fuente: Dirección de Contingencias Climáticas de Mendoza</span><span>Las proyecciones son estimaciones, no pronósticos oficiales.</span></footer>
  </main>;
}

interface BeforeInstallPromptEvent extends Event { prompt(): Promise<void>; }
export default App;

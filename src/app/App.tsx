import { useCallback, useEffect, useMemo, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { defaultRadarConfig } from '../config/radarConfig';
import { DEFAULT_RADAR_BOUNDS, type GeoPoint } from '../services/geography';
import { ImageProcessorClient } from '../services/processor/ImageProcessorClient';
import type { ProcessedRadarFrame } from '../services/processor/ImageProcessor';
import { AlertEngine, SoundAlertPlayer } from '../services/alerts';
import { trackCellSequence } from '../services/tracking/CellTracker';
import { RadarIngestion } from '../services/radar/RadarIngestion';
import { RadarStorage } from '../services/radar/RadarStorage';
import type { RadarFrameMetadata, RadarIngestionSnapshot, RadarOperationalStatus } from '../types/radar';
import { formatMendozaClock, formatAgeLabelEs, getAgeMinutes } from '../utils/time';

const STATUS_LABEL: Record<RadarOperationalStatus, string> = { ONLINE: 'En vivo', DELAYED: 'Con demora', OFFLINE: 'Sin datos', ERROR: 'Error de conexión' };
const STATUS_CLASS: Record<RadarOperationalStatus, string> = { ONLINE: 'status-online', DELAYED: 'status-delayed', OFFLINE: 'status-offline', ERROR: 'status-error' };
const radarOrigin: GeoPoint = { lat: -34, lon: -68 };

function RadarMap({ imageUrl, cells, selectedCellId, onSelect }: { imageUrl: string | null; cells: ReturnType<typeof trackCellSequence>[number]['activeCells']; selectedCellId: string | null; onSelect: (id: string) => void }) {
  useEffect(() => {
    const node = document.getElementById('radar-map');
    if (!node) return;
    const map = L.map(node, { zoomControl: false, preferCanvas: true }).setView([-33.2, -68], 6);
    L.control.zoom({ position: 'bottomright' }).addTo(map);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors', maxZoom: 19, maxNativeZoom: 19 }).addTo(map);
    const layer = L.layerGroup().addTo(map);
    if (imageUrl) L.imageOverlay(imageUrl, [[DEFAULT_RADAR_BOUNDS.south, DEFAULT_RADAR_BOUNDS.west], [DEFAULT_RADAR_BOUNDS.north, DEFAULT_RADAR_BOUNDS.east]], { opacity: 0.78, interactive: false }).addTo(layer);
    for (const cell of cells) {
      const selected = cell.cellId === selectedCellId;
      L.circleMarker([cell.positionGeo.lat, cell.positionGeo.lon], { radius: selected ? 9 : 6, color: selected ? '#fbbf24' : '#7dd3fc', fillColor: selected ? '#f59e0b' : '#0ea5e9', fillOpacity: 0.9, weight: 2 })
        .bindTooltip(`${cell.currentCore.maxDbz} dBZ`, { direction: 'top' }).on('click', () => onSelect(cell.cellId)).addTo(layer);
    }
    L.circleMarker([radarOrigin.lat, radarOrigin.lon], { radius: 4, color: '#fff', fillColor: '#fff', fillOpacity: 1, weight: 1 }).bindTooltip('Radar DCC').addTo(layer);
    return () => { map.remove(); };
  }, [imageUrl, cells, selectedCellId, onSelect]);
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
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const [selectedCellId, setSelectedCellId] = useState<string | null>(null);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(false);

  useEffect(() => {
    const unsub = ingestion.subscribe((next) => {
      setSnapshot(next);
      void storage.getValidFramesMetadata().then((records) => setFrames(records.slice(-18)));
    });
    ingestion.start();
    return () => { unsub(); ingestion.stop(); processor.dispose(); void soundPlayer.dispose(); };
  }, [ingestion, storage, processor, soundPlayer]);

  useEffect(() => {
    if (frames.length === 0) { setProcessed([]); return; }
    let cancelled = false;
    void (async () => {
      const subset = frames.slice(-6);
      const results: ProcessedRadarFrame[] = [];
      for (const meta of subset) {
        const record = await storage.getFrameById(meta.id);
        if (!record) continue;
        try { results.push(await processor.processAndCacheFrame(record, storage, DEFAULT_RADAR_BOUNDS)); } catch (error) { console.error('No se pudo procesar el frame', meta.id, error); }
      }
      if (!cancelled) { setProcessed(results); setSelectedIndex(results.length - 1); }
    })();
    return () => { cancelled = true; };
  }, [frames, storage, processor]);

  useEffect(() => {
    const listener = (event: Event) => { event.preventDefault(); setInstallPrompt(event as BeforeInstallPromptEvent); };
    window.addEventListener('beforeinstallprompt', listener);
    return () => window.removeEventListener('beforeinstallprompt', listener);
  }, []);

  const activeFrame = processed[selectedIndex] ?? null;
  const trackingHistory = useMemo(() => processed.length ? trackCellSequence(processed) : [], [processed]);
  const tracks = trackingHistory[selectedIndex]?.activeCells ?? [];
  const selectedCell = tracks.find((cell) => cell.cellId === selectedCellId) ?? tracks[0] ?? null;
  const selectCell = useCallback((id: string) => setSelectedCellId(id), []);
  const alerts = useMemo(() => alertEngine.evaluate(tracks, { radarFresh: snapshot.isDataFreshForAlerts }), [alertEngine, tracks, snapshot.isDataFreshForAlerts]);
  const selectedAlert = alerts.find((alert) => alert.cellId === selectedCell?.cellId) ?? null;

  useEffect(() => {
    if (!soundEnabled || !snapshot.isDataFreshForAlerts) return;
    for (const alert of alerts) if (alertEngine.shouldNotify(alert)) void soundPlayer.play();
  }, [alerts, alertEngine, soundEnabled, snapshot.isDataFreshForAlerts, soundPlayer]);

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

  async function installApp() { if (!installPrompt) return; await installPrompt.prompt(); setInstallPrompt(null); }

  return <main className="app-shell">
    <header className="topbar">
      <a className="brand" href="#"><span className="brand-mark">⌁</span><span><strong>Mendoza Radar</strong><small>MONITOREO METEOROLÓGICO</small></span></a>
      <div className="top-actions"><span className={`status-pill ${STATUS_CLASS[snapshot.status]}`}><i />{STATUS_LABEL[snapshot.status]}</span>{installPrompt && <button className="button button-quiet" onClick={() => void installApp()}>Instalar app</button>}<button className="button button-quiet refresh" onClick={() => void ingestion.pollOnce()} disabled={snapshot.isPolling} aria-label="Actualizar radar">{snapshot.isPolling ? 'Actualizando…' : '↻ Actualizar'}</button></div>
    </header>
    <section className="dashboard">
      <div className="map-panel">
        <div className="map-heading"><div><p className="eyebrow">RADAR DCC · MENDOZA</p><h1>Reflectividad <span>dBZ</span></h1></div><div className="frame-time"><span className="live-dot" />{activeTime}<small>{snapshot.latestFrame ? `Último dato ${formatAgeLabelEs(getAgeMinutes(new Date(snapshot.latestFrame.timestampUtc), new Date()))}` : 'Sin imágenes disponibles'}</small></div></div>
        <RadarMap imageUrl={previewUrl} cells={tracks} selectedCellId={selectedCell?.cellId ?? null} onSelect={selectCell} />
        <div className="map-legend"><span><i className="legend-echo" />Ecos de precipitación</span><span><i className="legend-cell" />Núcleo identificado</span><span className="legend-scale"><i /><i /><i /><i /><i /><small>10 — 60+ dBZ</small></span></div>
        <div className="timeline"><div className="timeline-label"><span>SECUENCIA</span><span>{processed.length ? `${selectedIndex + 1} / ${processed.length}` : 'Cargando cuadros…'}</span></div><input aria-label="Seleccionar imagen de radar" type="range" min="0" max={Math.max(0, processed.length - 1)} value={Math.max(0, selectedIndex)} onChange={(event) => setSelectedIndex(Number(event.target.value))} disabled={processed.length < 2} /><div className="timeline-times"><span>{processed[0] ? formatMendozaClock(new Date(processed[0].timestampUtc), defaultRadarConfig.localTimezone) : '—'}</span><button onClick={() => setSelectedIndex(processed.length - 1)} disabled={!processed.length}>IR A ACTUAL</button><span>{processed.at(-1) ? formatMendozaClock(new Date(processed.at(-1)!.timestampUtc), defaultRadarConfig.localTimezone) : '—'}</span></div></div>
      </div>
      <aside className="side-panel">
        <section className="panel-card operational"><div className="card-title"><div><p className="eyebrow">ESTADO DEL SERVICIO</p><h2>{STATUS_LABEL[snapshot.status]}</h2></div><span className={`status-icon ${STATUS_CLASS[snapshot.status]}`}>{snapshot.status === 'ONLINE' ? '✓' : '!'}</span></div><p className="muted">{snapshot.statusMessage}</p><div className="operational-meta"><span>Actualizado <b>{latestLabel}</b></span><span>Almacenados <b>{snapshot.storedFrameCount} cuadros</b></span></div>{snapshot.lastError && <p className="inline-error">{snapshot.lastError}</p>}</section>
        <section className="panel-card"><div className="section-heading"><div><p className="eyebrow">ANÁLISIS EN VIVO</p><h2>Celdas detectadas <span className="count">{tracks.length}</span></h2></div></div>{tracks.length === 0 ? <div className="empty-state"><span>◌</span><p>No hay núcleos activos en este cuadro.</p><small>La detección requiere ecos de reflectividad sostenidos.</small></div> : <div className="cell-list">{tracks.map((cell) => <button key={cell.cellId} className={`cell-row ${selectedCell?.cellId === cell.cellId ? 'selected' : ''}`} onClick={() => setSelectedCellId(cell.cellId)}><span className="cell-symbol">✳</span><span className="cell-info"><b>{cell.cellId.replace('_', ' ').toUpperCase()}</b><small>{cell.directionLabel} · {cell.speedKmH === null ? 'sin vector' : `${Math.round(cell.speedKmH)} km/h`}</small></span><span className="dbz-value">{cell.currentCore.maxDbz}<small>dBZ</small></span></button>)}</div>}</section>
        <section className="panel-card risk-card"><div className="section-heading"><div><p className="eyebrow">PROYECCIÓN · 45 MIN</p><h2>{selectedAlert ? `Riesgo ${selectedAlert.risk.toLowerCase()}` : 'Sin riesgo activo'}</h2></div><span className={`risk-badge risk-${selectedAlert?.risk.toLowerCase() ?? 'none'}`}>{selectedAlert?.risk ?? '—'}</span></div>{selectedCell && selectedAlert ? <><p className="muted">{selectedAlert.movement === 'APPROACHING' ? 'La celda se aproxima al área de referencia.' : selectedAlert.movement === 'RECEDING' ? 'La celda se desplaza alejándose del área de referencia.' : 'Movimiento sin tendencia clara de aproximación.'}</p><div className="projection-row">{selectedAlert.projection.positions.map((position) => <div key={position.minutes}><small>+{position.minutes} min</small><b>{position.center.lat.toFixed(2)}°, {position.center.lon.toFixed(2)}°</b><span>±{Math.round(position.radiusKm)} km</span></div>)}</div><div className="confidence-row"><span>Confianza del seguimiento</span><b>{selectedAlert.confidence === 'HIGH' ? 'Alta' : selectedAlert.confidence === 'MEDIUM' ? 'Media' : 'Baja'}</b></div></> : <p className="muted">Las proyecciones aparecerán cuando se detecte una celda.</p>}</section>
        <section className="panel-card sound-card"><div><b>Alertas sonoras</b><small>Requiere habilitación del navegador</small></div><button className={`toggle ${soundEnabled ? 'on' : ''}`} aria-label="Alternar sonido" aria-pressed={soundEnabled} onClick={() => setSoundEnabled(!soundEnabled)}><i /></button></section>
      </aside>
    </section>
    <footer className="app-footer"><span>Fuente: Dirección de Contingencias Climáticas de Mendoza</span><span>Las proyecciones son estimaciones, no pronósticos oficiales.</span></footer>
  </main>;
}

interface BeforeInstallPromptEvent extends Event { prompt(): Promise<void>; }
export default App;

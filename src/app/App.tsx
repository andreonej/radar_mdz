import { useEffect, useMemo, useState } from 'react';
import { defaultRadarConfig } from '../config/radarConfig';
import { RadarIngestion } from '../services/radar/RadarIngestion';
import { RadarStorage } from '../services/radar/RadarStorage';
import type { RadarFrameMetadata, RadarIngestionSnapshot, RadarOperationalStatus } from '../types/radar';
import { formatAgeLabelEs, formatMendozaClock, getAgeMinutes } from '../utils/time';

const STATUS_BADGE_CLASS: Record<RadarOperationalStatus, string> = {
  ONLINE: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  DELAYED: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  OFFLINE: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  ERROR: 'bg-red-600/25 text-red-200 border-red-500/50',
};

export function App() {
  const storage = useMemo(
    () => new RadarStorage(defaultRadarConfig.dbName, defaultRadarConfig.dbVersion),
    []
  );
  const ingestion = useMemo(
    () => new RadarIngestion({ config: defaultRadarConfig, storage }),
    [storage]
  );

  const [snapshot, setSnapshot] = useState<RadarIngestionSnapshot>(() => ingestion.getSnapshot());
  const [frames, setFrames] = useState<RadarFrameMetadata[]>([]);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  useEffect(() => {
    const unsub = ingestion.subscribe((next) => {
      setSnapshot(next);
      void storage.getValidFramesMetadata().then(setFrames);
    });
    ingestion.start();
    return () => {
      unsub();
      ingestion.stop();
    };
  }, [ingestion, storage]);

  useEffect(() => {
    let activeObjectUrl: string | null = null;
    const latestId = snapshot.latestFrame?.id;
    if (!latestId) {
      setPreviewUrl(null);
      return;
    }

    void storage.getFrameById(latestId).then((rec) => {
      if (!rec) return;
      activeObjectUrl = URL.createObjectURL(rec.blob);
      setPreviewUrl(activeObjectUrl);
    });

    return () => {
      if (activeObjectUrl) {
        URL.revokeObjectURL(activeObjectUrl);
      }
    };
  }, [snapshot.latestFrame?.id, storage]);

  const latestLabel = useMemo(() => {
    if (!snapshot.latestFrame) return 'Sin cuadros válidos almacenados';
    const dt = new Date(snapshot.latestFrame.timestampUtc);
    const clock = formatMendozaClock(dt, defaultRadarConfig.localTimezone);
    const age = formatAgeLabelEs(getAgeMinutes(dt, new Date()));
    return `Última imagen: ${clock} — ${age}`;
  }, [snapshot.latestFrame]);

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100 p-4 sm:p-6">
      <div className="mx-auto max-w-3xl space-y-4">
        <header className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/90 p-4">
          <div>
            <h1 className="text-lg font-bold tracking-tight text-sky-300">Mendoza Radar Alert</h1>
            <p className="text-xs text-slate-400">Fase 1 — Diagnóstico de Motor de Ingesta</p>
          </div>
          <span
            className={`rounded-full border px-3 py-1 text-xs font-semibold ${STATUS_BADGE_CLASS[snapshot.status]}`}
          >
            {snapshot.status}
          </span>
        </header>

        <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-sm font-semibold text-slate-100">{snapshot.statusMessage}</p>
              <p className="text-xs text-slate-400">{latestLabel}</p>
            </div>
            <button
              type="button"
              onClick={() => void ingestion.pollOnce()}
              disabled={snapshot.isPolling}
              className="rounded-lg bg-sky-600 px-3 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              {snapshot.isPolling ? 'Consultando...' : 'Actualizar ahora'}
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div className="rounded-lg bg-slate-950/60 p-2.5 border border-slate-800">
              <span className="text-slate-400 block">Fuente</span>
              <span className="font-mono font-semibold">{snapshot.sourceMode}</span>
            </div>
            <div className="rounded-lg bg-slate-950/60 p-2.5 border border-slate-800">
              <span className="text-slate-400 block">Frames en IndexedDB</span>
              <span className="font-mono font-semibold">{snapshot.storedFrameCount}</span>
            </div>
            <div className="rounded-lg bg-slate-950/60 p-2.5 border border-slate-800">
              <span className="text-slate-400 block">Apto para alertas</span>
              <span className="font-mono font-semibold">
                {snapshot.isDataFreshForAlerts ? 'SÍ' : 'NO'}
              </span>
            </div>
            <div className="rounded-lg bg-slate-950/60 p-2.5 border border-slate-800">
              <span className="text-slate-400 block">Dimensiones</span>
              <span className="font-mono font-semibold">
                {snapshot.latestFrame
                  ? `${snapshot.latestFrame.width}x${snapshot.latestFrame.height}`
                  : '--'}
              </span>
            </div>
          </div>

          {snapshot.lastError && (
            <div className="rounded-lg border border-red-500/40 bg-red-950/40 p-2.5 text-xs text-red-200">
              Último error: {snapshot.lastError}
            </div>
          )}
        </section>

        {previewUrl && (
          <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
              Último PNG crudo recuperado (sin mapa todavía — Fase 2/6)
            </h2>
            <div className="flex justify-center rounded-lg bg-slate-950 p-2 border border-slate-800">
              <img
                src={previewUrl}
                alt="Último cuadro de reflectividad del radar"
                className="max-h-80 w-auto object-contain"
              />
            </div>
          </section>
        )}

        <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
            Frames validados almacenados ({frames.length})
          </h2>
          {frames.length === 0 ? (
            <p className="text-xs text-slate-500">Sin frames registrados todavía.</p>
          ) : (
            <ul className="space-y-1 text-xs font-mono text-slate-300 max-h-48 overflow-y-auto">
              {[...frames].reverse().map((f) => (
                <li
                  key={f.id}
                  className="flex items-center justify-between rounded bg-slate-950/50 px-2.5 py-1.5 border border-slate-800/80"
                >
                  <span>{f.id}</span>
                  <span className="text-slate-400">{f.timestampLocal}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}

export default App;

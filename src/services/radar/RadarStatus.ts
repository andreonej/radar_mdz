import type { RadarConfig } from '../../config/radarConfig';
import type { RadarFrameMetadata, RadarOperationalStatus } from '../../types/radar';
import { formatAgeLabelEs, getAgeMinutes } from '../../utils/time';

export interface EvaluatedRadarStatus {
  status: RadarOperationalStatus;
  statusMessage: string;
  isDataFreshForAlerts: boolean;
  ageMinutes: number | null;
}

export function evaluateRadarStatus(params: {
  latestFrame: RadarFrameMetadata | null;
  now: Date;
  config: RadarConfig;
  lastFetchError: string | null;
  hadBlockingError: boolean;
}): EvaluatedRadarStatus {
  const { latestFrame, now, config, lastFetchError, hadBlockingError } = params;

  if (!latestFrame) {
    if (hadBlockingError) {
      return {
        status: 'ERROR',
        statusMessage: lastFetchError ?? 'Error al consultar la fuente del radar.',
        isDataFreshForAlerts: false,
        ageMinutes: null,
      };
    }
    return {
      status: 'OFFLINE',
      statusMessage: 'RADAR OFFLINE / SIN DATOS RECIENTES',
      isDataFreshForAlerts: false,
      ageMinutes: null,
    };
  }

  const frameDate = new Date(latestFrame.timestampUtc);
  const ageMinutes = getAgeMinutes(frameDate, now);
  const ageLabel = formatAgeLabelEs(ageMinutes);

  if (ageMinutes <= config.onlineMaxAgeMinutes) {
    return {
      status: 'ONLINE',
      statusMessage: `RADAR ONLINE (${ageLabel})`,
      isDataFreshForAlerts: true,
      ageMinutes,
    };
  }

  if (ageMinutes <= config.delayedMaxAgeMinutes) {
    return {
      status: 'DELAYED',
      statusMessage: `RADAR CON DEMORA (${ageLabel})`,
      isDataFreshForAlerts: true,
      ageMinutes,
    };
  }

  if (hadBlockingError && lastFetchError) {
    return {
      status: 'OFFLINE',
      statusMessage: `RADAR OFFLINE / SIN DATOS RECIENTES (${ageLabel})`,
      isDataFreshForAlerts: false,
      ageMinutes,
    };
  }

  return {
    status: 'OFFLINE',
    statusMessage: `RADAR OFFLINE / SIN DATOS RECIENTES (${ageLabel})`,
    isDataFreshForAlerts: false,
    ageMinutes,
  };
}

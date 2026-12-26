import {
  applyBedAcAction,
  cloneAcState,
  cloneBedState,
  createDefaultAcState,
  createDefaultBedState,
} from '../../lib/bed-ac.js';
import { sanitizeWeatherSnapshot } from '../../lib/weather.js';
import { defaultClimate } from './climate-state.js';

export const id = 'climate';
export const actionTypes = ['set_environment'];

type BedState = {
  inBed: boolean;
  duvetType: 'thin_duvet' | 'thick_duvet' | null;
  coverage: 'none' | 'partial_legs' | 'full';
  lastEvent: 'entered_bed' | 'left_bed' | 'covered' | 'pulled_back' | 'uncovered' | 'kicked_off' | 'changed_duvet' | null;
  lastEventAtSimSec: number | null;
};

type AcState = {
  on: boolean;
  mode: 'cool' | 'heat' | 'fan' | 'dry' | 'auto' | null;
  targetTemperatureC: number | null;
  fanLevel: 'low' | 'medium' | 'high' | 'auto' | null;
  timerMin: number | null;
};

type IndoorClimate = {
  airTemperatureC: number;
  relativeHumidityPct: number;
  airSpeedMs: number | null;
  source: 'default' | 'manual' | 'legacy_climate';
};

type OutdoorWeather = {
  temperature2mC: number;
  relativeHumidity2mPct: number;
  windSpeed10mMs: number | null;
  windReferenceHeightM: 10;
  precipitationMm: number | null;
  uvIndex: number | null;
  shortwaveRadiationWm2: number | null;
  observationTimeIso: string | null;
  fetchedAtMs: number | null;
  ttlMs: number | null;
  stale: boolean;
  source: 'open-meteo' | 'manual' | 'recorded_snapshot' | 'simulated';
  location: {
    label: string | null;
    latitude: number;
    longitude: number;
    resolution: 'city' | 'coordinates';
  } | null;
};

type ExposureState = {
  environment: 'indoor' | 'outdoor_sheltered' | 'outdoor_exposed';
  rainSheltered: boolean | null;
};

type ClimateState = {
  airTemperatureC: number;
  relativeHumidityPct: number;
  indoor: IndoorClimate | null;
  outdoor: OutdoorWeather | null;
  exposure: ExposureState;
  bed: BedState;
  ac: AcState;
  lightLux: number | null;
};

export const initialState: ClimateState = {
  ...defaultClimate,
  indoor: null,
  outdoor: null,
  exposure: {
    environment: 'indoor',
    rainSheltered: null,
  },
  bed: createDefaultBedState() as BedState,
  ac: createDefaultAcState() as AcState,
  lightLux: null,
};

export const fields = {
  airTemperatureC: { unit: '°C', mode: 'absolute' },
  relativeHumidityPct: { unit: '%', mode: 'absolute' },
  indoor: { unit: 'record', mode: 'absolute' },
  outdoor: { unit: 'record', mode: 'absolute' },
  exposure: { unit: 'record', mode: 'absolute' },
  bed: { unit: 'record', mode: 'absolute' },
  ac: { unit: 'record', mode: 'absolute' },
  lightLux: { unit: 'lx', mode: 'absolute' },
};

type IO = {
  read(id: 'climate'): Readonly<Partial<ClimateState>> | undefined;
  readonly actions: readonly Readonly<Record<string, unknown>>[];
  readonly simulatedSeconds?: number;
  readonly wallTimeMs?: number;
  write(next: ClimateState): void;
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isValidTempRh(temp: unknown, rh: unknown): temp is number {
  return typeof temp === 'number' && Number.isFinite(temp)
    && typeof rh === 'number' && Number.isFinite(rh)
    && rh >= 0 && rh <= 100;
}

function cloneIndoor(raw: unknown): IndoorClimate | null {
  if (!isPlainRecord(raw)) return null;
  if (!isValidTempRh(raw.airTemperatureC, raw.relativeHumidityPct)) return null;
  const airSpeedMs = typeof raw.airSpeedMs === 'number' && Number.isFinite(raw.airSpeedMs) && raw.airSpeedMs >= 0
    ? raw.airSpeedMs
    : null;
  const source = raw.source === 'manual' || raw.source === 'default' || raw.source === 'legacy_climate'
    ? raw.source
    : 'manual';
  return {
    airTemperatureC: raw.airTemperatureC,
    relativeHumidityPct: raw.relativeHumidityPct as number,
    airSpeedMs,
    source,
  };
}

function cloneExposure(raw: unknown): ExposureState {
  if (!isPlainRecord(raw)) return { environment: 'indoor', rainSheltered: null };
  const environment = raw.environment === 'outdoor_sheltered' || raw.environment === 'outdoor_exposed'
    ? raw.environment
    : 'indoor';
  const rainSheltered = typeof raw.rainSheltered === 'boolean' ? raw.rainSheltered : null;
  return { environment, rainSheltered };
}

export function resolveIndoorClimate(climatePart: Readonly<Partial<ClimateState>> | undefined): IndoorClimate {
  const explicit = cloneIndoor(climatePart?.indoor);
  if (explicit) return explicit;
  const airTemperatureC = typeof climatePart?.airTemperatureC === 'number' && Number.isFinite(climatePart.airTemperatureC)
    ? climatePart.airTemperatureC
    : defaultClimate.airTemperatureC;
  const relativeHumidityPct = typeof climatePart?.relativeHumidityPct === 'number'
    && Number.isFinite(climatePart.relativeHumidityPct)
    && climatePart.relativeHumidityPct >= 0
    && climatePart.relativeHumidityPct <= 100
    ? climatePart.relativeHumidityPct
    : defaultClimate.relativeHumidityPct;
  return {
    airTemperatureC,
    relativeHumidityPct,
    airSpeedMs: null,
    source: 'legacy_climate',
  };
}

export function heartbeat(io: IO): void {
  const prev = io.read(id);
  let airTemperatureC = typeof prev?.airTemperatureC === 'number' && Number.isFinite(prev.airTemperatureC)
    ? prev.airTemperatureC
    : defaultClimate.airTemperatureC;
  let relativeHumidityPct = typeof prev?.relativeHumidityPct === 'number'
    && Number.isFinite(prev.relativeHumidityPct)
    && prev.relativeHumidityPct >= 0
    && prev.relativeHumidityPct <= 100
    ? prev.relativeHumidityPct
    : defaultClimate.relativeHumidityPct;
  let indoor = cloneIndoor(prev?.indoor);
  let outdoor = sanitizeWeatherSnapshot(prev?.outdoor, { nowMs: io.wallTimeMs }) as OutdoorWeather | null;
  let exposure = cloneExposure(prev?.exposure);
  let bed = cloneBedState(prev?.bed) as BedState;
  let ac = cloneAcState(prev?.ac) as AcState;
  let lightLux = typeof prev?.lightLux === 'number' && Number.isFinite(prev.lightLux) && prev.lightLux >= 0
    ? prev.lightLux
    : null;
  let changed = false;

  // Refresh staleness flag deterministically against simulation wallTimeMs when a TTL exists.
  if (outdoor !== null && prev?.outdoor && (prev.outdoor as OutdoorWeather).stale !== outdoor.stale) {
    changed = true;
  }

  for (const action of io.actions) {
    if (action?.type !== 'set_environment') continue;
    const op = typeof action.op === 'string' ? action.op : null;

    if (op === 'set_outdoor_weather') {
      const nextOutdoor = sanitizeWeatherSnapshot(action.weather ?? action, { nowMs: io.wallTimeMs }) as OutdoorWeather | null;
      if (!nextOutdoor) continue;
      // Preserve current indoor room state explicitly so outdoor snapshots NEVER overwrite indoor microclimate.
      if (indoor === null) {
        indoor = {
          airTemperatureC,
          relativeHumidityPct,
          airSpeedMs: null,
          source: 'legacy_climate',
        };
      }
      outdoor = nextOutdoor;
      if (exposure.environment !== 'indoor') {
        airTemperatureC = outdoor.temperature2mC;
        relativeHumidityPct = outdoor.relativeHumidity2mPct;
      }
      changed = true;
      continue;
    }

    if (op === 'clear_outdoor_weather') {
      if (outdoor !== null) {
        outdoor = null;
        if (exposure.environment !== 'indoor' && indoor !== null) {
          airTemperatureC = indoor.airTemperatureC;
          relativeHumidityPct = indoor.relativeHumidityPct;
        }
        changed = true;
      }
      continue;
    }

    if (op === 'set_indoor') {
      if (!isValidTempRh(action.airTemperatureC, action.relativeHumidityPct)) continue;
      const airSpeedMs = typeof action.airSpeedMs === 'number'
        && Number.isFinite(action.airSpeedMs)
        && action.airSpeedMs >= 0
        ? action.airSpeedMs
        : null;
      indoor = {
        airTemperatureC: action.airTemperatureC,
        relativeHumidityPct: action.relativeHumidityPct as number,
        airSpeedMs,
        source: 'manual',
      };
      if (exposure.environment === 'indoor') {
        airTemperatureC = indoor.airTemperatureC;
        relativeHumidityPct = indoor.relativeHumidityPct;
      }
      changed = true;
      continue;
    }

    if (op === 'set_exposure') {
      const env = action.environment;
      if (env !== 'indoor' && env !== 'outdoor_sheltered' && env !== 'outdoor_exposed') continue;
      if (indoor === null) {
        indoor = {
          airTemperatureC,
          relativeHumidityPct,
          airSpeedMs: null,
          source: 'legacy_climate',
        };
      }
      const rainSheltered = typeof action.rainSheltered === 'boolean'
        ? action.rainSheltered
        : (env === 'indoor' || env === 'outdoor_sheltered' ? true : null);
      exposure = { environment: env, rainSheltered };
      if (env === 'indoor') {
        airTemperatureC = indoor.airTemperatureC;
        relativeHumidityPct = indoor.relativeHumidityPct;
      } else {
        if (bed.inBed) {
          bed = {
            ...bed,
            inBed: false,
            coverage: 'none',
            lastEvent: 'left_bed',
            lastEventAtSimSec: typeof io.simulatedSeconds === 'number' && Number.isFinite(io.simulatedSeconds)
              ? io.simulatedSeconds
              : null,
          };
        }
        if (outdoor !== null) {
          airTemperatureC = outdoor.temperature2mC;
          relativeHumidityPct = outdoor.relativeHumidity2mPct;
        }
      }
      changed = true;
      continue;
    }

    if (op === 'set_light') {
      if (action.lux === null) {
        if (lightLux !== null) {
          lightLux = null;
          changed = true;
        }
        continue;
      }
      if (typeof action.lux !== 'number' || !Number.isFinite(action.lux) || action.lux < 0) continue;
      if (lightLux !== action.lux) {
        lightLux = action.lux;
        changed = true;
      }
      continue;
    }

    // Explicit bed, duvet, and virtual AC state/command ops (invalid inputs never write state;
    // AC target temperature NEVER overwrites room airTemperatureC/indoor).
    const bedAcResult = applyBedAcAction(bed, ac, action, {
      simulatedSeconds: io.simulatedSeconds,
      exposureEnvironment: exposure.environment,
    });
    if (bedAcResult.handled) {
      if (bedAcResult.changed) {
        bed = bedAcResult.bed as BedState;
        ac = bedAcResult.ac as AcState;
        changed = true;
      }
      continue;
    }

    // Legacy set_environment without op: only complete valid temperature/RH pairs take effect, last valid wins.
    if (op === null && isValidTempRh(action.airTemperatureC, action.relativeHumidityPct)) {
      airTemperatureC = action.airTemperatureC;
      relativeHumidityPct = action.relativeHumidityPct as number;
      if (indoor !== null && exposure.environment === 'indoor') {
        indoor = {
          ...indoor,
          airTemperatureC,
          relativeHumidityPct,
          source: 'manual',
        };
      }
      changed = true;
    }
  }

  if (changed) {
    io.write({
      airTemperatureC,
      relativeHumidityPct,
      indoor,
      outdoor,
      exposure,
      bed,
      ac,
      lightLux,
    });
  }
}
